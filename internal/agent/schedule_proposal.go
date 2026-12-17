package agent

import (
	"context"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

const proposalTool = "propose_schedule"

func scheduleClock(now time.Time, zone string) (time.Time, error) {
	if zone == "" {
		return time.Time{}, nil
	}
	if len(zone) > 100 || zone == "Local" {
		return time.Time{}, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_timezone")
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		return time.Time{}, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_timezone")
	}
	return now.In(loc), nil
}

// ScheduleDraft is ephemeral and scoped to one accepted turn. It contains
// only source references and the untrusted proposal, never an execution grant.
// It is not a transport type. The UI only receives ID and a validated form.
type ScheduleDraft struct {
	draftSource
	scheduleDetails
}

type scheduleDetails struct {
	PreviousInputID, ProviderID, ModelID string
	Reference                            time.Time
	Arguments                            string
}

func (m *Manager) PendingSchedule(conversationID string, revision int64) (ScheduleDraft, bool) {
	d, ok := m.pendingDraft(conversationID, revision)
	if !ok || d.schedule == nil {
		return ScheduleDraft{}, false
	}
	return ScheduleDraft{d.draftSource, *d.schedule}, true
}

func (m *Manager) DismissSchedule(conversationID, id string) {
	m.dismissDraft(conversationID, id)
}

func (p *piRun) isScheduleTurn() bool {
	return len(p.exchanges) == 1 && p.exchanges[0].proposal.ToolName == proposalTool
}

// Pi finishes immediately after schema validation. Only a matching tools
// exchange can pass arguments to the scheduler. Invalid fields stay editable
// without another charged turn or a general tool dispatch.
func (p *piRun) finishProposal(ctx context.Context) error {
	if p.step != 1 || !p.isScheduleTurn() || !p.state.scope.Proposals.Schedule || p.state.scope.clock.IsZero() || ctx.Err() != nil {
		return piworker.ErrProtocol
	}
	messages := p.request.Messages
	if len(messages) == 0 || messages[len(messages)-1].SourceID != p.run.InputMessageID {
		return piworker.ErrProtocol
	}
	d := scheduleDetails{Reference: p.state.scope.clock, ProviderID: p.run.ProviderID, ModelID: p.run.ModelID}
	if len(p.waiting) == 0 {
		d.Arguments = string(p.exchanges[0].proposal.ArgumentsJSON)
	}
	d.PreviousInputID = priorUserInput(messages[:len(messages)-1])
	note := "已生成定时草案。确认后才会创建任务。"
	if p.text.Len() > 0 {
		note = "\n\n" + note
	}
	if err := p.manager.appendAssistantDelta(context.Background(), p.active, p.run, p.state, note); err != nil {
		return apperr.New(apperr.CodeStorageUnavailable, "schedule.draft_failed")
	}
	if p.state.assistantRevision != 0 {
		p.state.proposal = &turnDraft{draftSource: p.draftSource(), schedule: &d}
	}
	p.outcome.StopReason = "stop"
	return nil
}

// Use only a prior, unexpanded user message that survived context selection.
// Never recover a quote from summaries, tools, the assistant or another branch.
func priorUserInput(messages []provider.TurnMessage) string {
	for i := len(messages) - 1; i >= 0; i-- {
		msg := messages[i]
		if msg.Role == storage.RoleUser {
			if !msg.Summary && msg.ToolCallID == "" && eligibleForProposal(msg.Content) {
				return msg.SourceID
			}
			break
		}
	}
	return ""
}
