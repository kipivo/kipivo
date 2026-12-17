package agent

import (
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// This scope is internal to request construction. Only the interactive
// composer can supply a clock. Delegated work and schedules never inherit it.
type requestScope struct {
	child bool
	clock time.Time
}

func eligibleForProposal(text string) bool {
	text = strings.TrimSpace(text)
	return text != "" && len(text) <= 16384 && !addressed(text) && !strings.HasPrefix(text, "/") && !strings.Contains(text, "conv_")
}

// Only a completed interactive answer can own a draft. Scheduling and
// memory are mutually exclusive and share a single bounded lifetime.
type draftSource struct {
	ID, ConversationID, BotID, RunID, LeafID, InputID string
	Revision                                          int64
}

type turnDraft struct {
	draftSource
	expires     time.Time
	schedule    *scheduleDetails
	memoryQuote string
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
