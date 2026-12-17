package agent

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

const proposalTool = "propose_schedule"

// This scope is internal to request construction. Only the interactive
// composer can supply a clock. Delegated work and schedules never inherit it.
type requestScope struct {
	child bool
	clock time.Time
}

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

func eligibleForProposal(text string) bool {
	text = strings.TrimSpace(text)
	return text != "" && len(text) <= 16384 && !addressed(text) && !strings.HasPrefix(text, "/") && !strings.Contains(text, "conv_")
}

// ScheduleDraft is ephemeral and scoped to one accepted turn. It contains
// only source references and the untrusted proposal, never an execution grant.
// It is not a transport type. The UI only receives ID and a validated form.
type ScheduleDraft struct {
	ID, ConversationID, BotID, RunID, LeafID string
	InputID, PreviousInputID                 string
	ProviderID, ModelID                      string
	Revision                                 int64
	Reference                                time.Time
	Arguments                                string
	expires                                  time.Time
}

type scheduleDrafts struct {
	mu             sync.Mutex
	byConversation map[string]ScheduleDraft
}

func (m *Manager) rememberDraft(d ScheduleDraft) {
	now := m.currentTime()
	d.expires = now.Add(15 * time.Minute)
	b := &m.drafts
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.byConversation == nil {
		b.byConversation = make(map[string]ScheduleDraft)
	}
	oldest := ""
	for id, old := range b.byConversation {
		if !old.expires.After(now) {
			delete(b.byConversation, id)
			continue
		}
		if oldest == "" || old.expires.Before(b.byConversation[oldest].expires) {
			oldest = id
		}
	}
	if _, exists := b.byConversation[d.ConversationID]; !exists && len(b.byConversation) >= 128 {
		delete(b.byConversation, oldest)
	}
	b.byConversation[d.ConversationID] = d
}

// PendingSchedule returns only a proposal for the same selected branch.
func (m *Manager) PendingSchedule(conversationID string, revision int64) (ScheduleDraft, bool) {
	now := m.currentTime()
	b := &m.drafts
	b.mu.Lock()
	defer b.mu.Unlock()
	d, ok := b.byConversation[conversationID]
	if !ok || d.Revision != revision {
		return ScheduleDraft{}, false
	}
	if !d.expires.After(now) {
		delete(b.byConversation, conversationID)
		return ScheduleDraft{}, false
	}
	return d, true
}

func (m *Manager) DismissSchedule(conversationID, id string) {
	b := &m.drafts
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.byConversation[conversationID].ID == id {
		delete(b.byConversation, conversationID)
	}
}

func (p *piRun) isScheduleTurn() bool {
	return len(p.exchanges) == 1 && p.exchanges[0].proposal.ToolName == proposalTool
}

// Pi finishes immediately after schema validation. Only a matching tools
// exchange can pass arguments to the scheduler. Invalid fields stay editable
// without another charged turn or a general tool dispatch.
func (p *piRun) finishProposal(ctx context.Context) error {
	if p.step != 1 || !p.isScheduleTurn() || p.state.clock.IsZero() || ctx.Err() != nil {
		return piworker.ErrProtocol
	}
	messages := p.request.Messages
	if len(messages) == 0 || messages[len(messages)-1].SourceID != p.run.InputMessageID {
		return piworker.ErrProtocol
	}
	d := ScheduleDraft{ID: uuid.NewString(), ConversationID: p.run.ConversationID, BotID: p.run.BotID,
		RunID: p.run.ID, InputID: p.run.InputMessageID, Reference: p.state.clock,
		ProviderID: p.run.ProviderID, ModelID: p.run.ModelID}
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
	d.Revision, d.LeafID = p.state.assistantRevision, p.state.assistantMsgID
	if d.Revision != 0 {
		p.state.proposal = &d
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
