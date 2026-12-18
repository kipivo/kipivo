package agent

import (
	"encoding/json/v2"
	"strings"

	"kipivo.local/kipivo/internal/storage"
)

const memoryTool = "propose_memory"

func (p *piRun) hasMemoryAnswer() bool {
	return len(p.exchanges) == 1 && p.exchanges[0].proposal.ToolName == memoryTool && strings.TrimSpace(p.text.String()) != ""
}

// Validate the original bytes, not Pi's potentially coerced arguments.
// Follow-ups may contain tool output and older messages after compaction.
// Only the user input that started this run can supply a quote.
func (p *piRun) proposedMemory(raw []byte) string {
	var args struct {
		Quote string `json:"quote"`
	}
	if json.Unmarshal(raw, &args, json.RejectUnknownMembers(true)) != nil {
		return ""
	}
	quote := strings.TrimSpace(args.Quote)
	if !validText(quote, 600) {
		return ""
	}
	for _, msg := range p.request.Messages {
		if msg.SourceID == p.run.InputMessageID && msg.Role == storage.RoleUser && !msg.Summary && msg.ToolCallID == "" &&
			advisorySource(strings.TrimSpace(msg.Content)) && strings.Contains(msg.Content, quote) {
			return quote
		}
	}
	return ""
}

// Task state and the approval transaction both resolve the handle against
// the completed pair on the selected branch, including prior decisions.
func (m *Manager) chatMemory(s taskSource) (MemoryCandidate, bool) {
	d, ok := m.pendingDraft(s.conv.ID, s.conv.SelectionRevision)
	if !ok || d.memoryQuote == "" || d.BotID != s.conv.BotID || s.conv.ActiveLeafMessageID == nil ||
		d.LeafID != *s.conv.ActiveLeafMessageID || len(s.history) < 2 {
		return MemoryCandidate{}, false
	}
	input, answer := s.history[len(s.history)-2], s.history[len(s.history)-1]
	if input.ID != d.InputID || answer.ID != d.LeafID || answer.ProducingRunID == nil || *answer.ProducingRunID != d.RunID {
		return MemoryCandidate{}, false
	}
	note, ok := s.candidate(input, d.memoryQuote)
	if !ok {
		return MemoryCandidate{}, false
	}
	note.ProposalID, note.ExpiresAtMS = d.memoryID, d.expires.UnixMilli()
	return note, true
}
