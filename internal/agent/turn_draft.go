package agent

import (
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

func eligibleForProposal(text string) bool {
	text = strings.TrimSpace(text)
	return text != "" && len(text) <= 16384 && !addressed(text) && !strings.HasPrefix(text, "/") && !strings.Contains(text, "conv_")
}

// Only a completed interactive answer can own a draft. Each proposal slot
// shares the turn's source and expiry, while confirmation or dismissal clears
// only the selected slot.
type draftSource struct {
	ID, ConversationID, BotID, RunID, LeafID, InputID string
	Revision                                          int64
}

type proposalSlot string

const (
	proposalSlotSchedule  proposalSlot = "schedule"
	proposalSlotMemory    proposalSlot = "memory"
	proposalSlotNextSteps proposalSlot = "nextSteps"
	ProposalSlotNextSteps              = string(proposalSlotNextSteps)
)

type turnDraft struct {
	draftSource
	created     time.Time
	expires     time.Time
	schedule    *scheduleDetails
	scheduleID  string
	memoryQuote string
	memoryID    string
	nextSteps   []string
	nextStepsID string
}

func (p *piRun) draftSource() draftSource {
	return draftSource{
		ID: uuid.NewString(), ConversationID: p.run.ConversationID, BotID: p.run.BotID,
		RunID: p.run.ID, InputID: p.run.InputMessageID,
		LeafID: p.state.assistantMsgID, Revision: p.state.assistantRevision,
	}
}

type turnDrafts struct {
	mu             sync.Mutex
	byConversation map[string]turnDraft
}

func (m *Manager) rememberDraft(d turnDraft) {
	now := m.currentTime()
	d.created = now
	d.expires = now.Add(15 * time.Minute)
	b := &m.drafts
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.byConversation == nil {
		b.byConversation = make(map[string]turnDraft)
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

func (m *Manager) pendingDraft(conversationID string, revision int64) (turnDraft, bool) {
	now := m.currentTime()
	b := &m.drafts
	b.mu.Lock()
	defer b.mu.Unlock()
	d, ok := b.byConversation[conversationID]
	if !ok || d.Revision != revision {
		return turnDraft{}, false
	}
	if !d.expires.After(now) {
		delete(b.byConversation, conversationID)
		return turnDraft{}, false
	}
	return d, true
}

func (m *Manager) dismissDraft(conversationID, id string) {
	b := &m.drafts
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.byConversation[conversationID].ID == id {
		delete(b.byConversation, conversationID)
	}
}

func (d turnDraft) slotID(slot proposalSlot) string {
	switch slot {
	case proposalSlotSchedule:
		return d.scheduleID
	case proposalSlotMemory:
		return d.memoryID
	case proposalSlotNextSteps:
		return d.nextStepsID
	default:
		return ""
	}
}

func (d *turnDraft) clearSlot(slot proposalSlot, id string) bool {
	if d == nil || id == "" || d.slotID(slot) != id {
		return false
	}
	switch slot {
	case proposalSlotSchedule:
		d.schedule, d.scheduleID = nil, ""
	case proposalSlotMemory:
		d.memoryQuote, d.memoryID = "", ""
	case proposalSlotNextSteps:
		d.nextSteps, d.nextStepsID = nil, ""
	default:
		return false
	}
	return true
}

func (d turnDraft) hasSlots() bool {
	return d.schedule != nil || d.memoryQuote != "" || len(d.nextSteps) != 0
}

// dismissDraftSlot invalidates one proposal while retaining any sibling slots
// created by the same completed turn. It returns false for a stale handle.
func (m *Manager) dismissDraftSlot(conversationID, id string, slot proposalSlot) bool {
	return m.dismissDraftSlotAt(conversationID, 0, id, slot)
}

func (m *Manager) dismissDraftSlotAt(conversationID string, revision int64, id string, slot proposalSlot) bool {
	b := &m.drafts
	b.mu.Lock()
	defer b.mu.Unlock()
	d, ok := b.byConversation[conversationID]
	if !ok || revision > 0 && d.Revision != revision || !d.expires.After(m.currentTime()) || !d.clearSlot(slot, id) {
		if ok && !d.expires.After(m.currentTime()) {
			delete(b.byConversation, conversationID)
		}
		return false
	}
	if d.hasSlots() {
		b.byConversation[conversationID] = d
	} else {
		delete(b.byConversation, conversationID)
	}
	return true
}
