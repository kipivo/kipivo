package agent

import (
	"encoding/json/v2"
	"strings"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
)

const nextStepsTool = "suggest_next_steps"

const (
	maxNextSteps      = 3
	maxNextStepLength = 240
)

func isProposalTool(name string) bool {
	return name == proposalTool || name == memoryTool || name == nextStepsTool
}

func (p *piRun) hasExecutableExchange() bool {
	for _, exchange := range p.exchanges {
		if !isProposalTool(exchange.proposal.ToolName) {
			return true
		}
	}
	return false
}

func (p *piRun) hasPendingProposal() bool {
	return p.scheduleProposal != nil || p.memoryQuote != "" || len(p.nextSteps) != 0
}

// NextStepsProposal is an ephemeral, no-side-effect suggestion attached to a
// completed assistant answer. The host rechecks the source before dismissing
// it, and selecting a step creates a new explicit user message.
type NextStepsProposal struct {
	ProposalID  string   `json:"proposalId"`
	ExpiresAtMS int64    `json:"expiresAtMs"`
	MessageID   string   `json:"messageId"`
	Steps       []string `json:"steps"`
}

func proposedNextSteps(raw []byte) []string {
	var args struct {
		Steps []string `json:"steps"`
	}
	if json.Unmarshal(raw, &args, json.RejectUnknownMembers(true)) != nil || len(args.Steps) == 0 || len(args.Steps) > maxNextSteps {
		return nil
	}
	seen := make(map[string]struct{}, len(args.Steps))
	steps := make([]string, 0, len(args.Steps))
	for _, rawStep := range args.Steps {
		step := strings.TrimSpace(rawStep)
		if !validText(step, maxNextStepLength) {
			return nil
		}
		key := strings.ToLower(step)
		if _, ok := seen[key]; ok {
			return nil
		}
		seen[key] = struct{}{}
		steps = append(steps, step)
	}
	return steps
}

func (p *piRun) publishDraft(schedule *scheduleDetails) {
	if p.state.assistantRevision == 0 {
		return
	}
	d := &turnDraft{draftSource: p.draftSource()}
	if schedule != nil {
		d.schedule, d.scheduleID = schedule, newProposalID()
	}
	if strings.TrimSpace(p.text.String()) != "" && p.memoryQuote != "" {
		d.memoryQuote, d.memoryID = p.memoryQuote, newProposalID()
	}
	if strings.TrimSpace(p.text.String()) != "" && len(p.nextSteps) != 0 {
		d.nextSteps, d.nextStepsID = append([]string(nil), p.nextSteps...), newProposalID()
	}
	if d.hasSlots() {
		p.state.proposal = d
	}
}

func newProposalID() string {
	return uuid.NewString()
}

func (m *Manager) PendingNextSteps(conversationID string, revision int64) (NextStepsProposal, bool) {
	d, ok := m.pendingDraft(conversationID, revision)
	if !ok || len(d.nextSteps) == 0 {
		return NextStepsProposal{}, false
	}
	return NextStepsProposal{ProposalID: d.nextStepsID, ExpiresAtMS: d.expires.UnixMilli(), MessageID: d.LeafID, Steps: append([]string(nil), d.nextSteps...)}, true
}

func (m *Manager) DismissNextSteps(conversationID string, revision int64, id string) error {
	if conversationID == "" || revision < 1 || id == "" || !m.dismissDraftSlotAt(conversationID, revision, id, proposalSlotNextSteps) {
		return apperr.New(apperr.CodeStaleSelection, "task.next_steps_unavailable")
	}
	return nil
}

func (m *Manager) chatNextSteps(s taskSource) (NextStepsProposal, bool) {
	d, ok := m.pendingDraft(s.conv.ID, s.conv.SelectionRevision)
	if !ok || len(d.nextSteps) == 0 || d.BotID != s.conv.BotID || s.conv.ActiveLeafMessageID == nil || d.LeafID != *s.conv.ActiveLeafMessageID || len(s.history) < 2 {
		return NextStepsProposal{}, false
	}
	input, answer := s.history[len(s.history)-2], s.history[len(s.history)-1]
	if input.ID != d.InputID || answer.ID != d.LeafID || answer.ProducingRunID == nil || *answer.ProducingRunID != d.RunID {
		return NextStepsProposal{}, false
	}
	return NextStepsProposal{
		ProposalID:  d.nextStepsID,
		ExpiresAtMS: d.expires.UnixMilli(),
		MessageID:   d.LeafID,
		Steps:       append([]string(nil), d.nextSteps...),
	}, true
}
