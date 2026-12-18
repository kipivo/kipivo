package agent

import (
	"context"
	"database/sql"

	"errors"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage"
)

type MemoryCandidate struct {
	ProposalID  string `json:"proposalId,omitempty"`
	ExpiresAtMS int64  `json:"expiresAtMs,omitempty"`
	ReplacesID  string `json:"replacesId,omitempty"`
	MessageID   string `json:"messageId"`
	Content     string `json:"content"`
}
type TaskState struct {
	Plan       storage.TaskPlan   `json:"plan"`
	Candidates []MemoryCandidate  `json:"candidates"`
	NextSteps  *NextStepsProposal `json:"nextSteps,omitempty"`
}

func planForBranch(ctx context.Context, repo storage.ConversationRepository, id string, branch []storage.Message) (storage.TaskPlan, error) {
	plans, err := repo.Plans(ctx, id)
	if err != nil {
		return storage.TaskPlan{}, err
	}
	byAnchor := make(map[string]storage.TaskPlan, len(plans))
	for _, plan := range plans {
		byAnchor[plan.Anchor] = plan
	}
	for i := len(branch) - 1; i >= 0; i-- {
		if p, ok := byAnchor[branch[i].ID]; ok && p.Anchor != "" {
			return p, nil
		}
	}
	if root, ok := byAnchor[""]; ok {
		return root, nil
	}
	return storage.TaskPlan{Steps: []storage.PlanStep{}}, nil
}

func validText(s string, limit int) bool {
	return s != "" && len(s) <= limit && utf8.ValidString(s) && !strings.ContainsRune(s, 0)
}

func normalizePlan(plan *storage.TaskPlan) error {
	bad := apperr.New(apperr.CodeUnsupportedCapability, "task.invalid_plan")
	plan.Goal = strings.TrimSpace(plan.Goal)
	if plan.Goal == "" && len(plan.Steps) == 0 {
		plan.Steps = []storage.PlanStep{}
		return nil
	}
	if !validText(plan.Goal, 1500) || len(plan.Steps) > 16 {
		return bad
	}
	if plan.Steps == nil {
		plan.Steps = []storage.PlanStep{}
	}
	active := false
	for i := range plan.Steps {
		step := &plan.Steps[i]
		seen := map[int]bool{}
		for _, d := range step.DependsOn {
			if d < 1 || d > i || seen[d] {
				return bad
			}
			seen[d] = true
		}
		if step.InProgress {
			if step.Done || active {
				return bad
			}
			active = true
		}
		step.Text = strings.TrimSpace(step.Text)
		if !validText(step.Text, 480) {
			return bad
		}
	}
	return nil
}

type taskSource struct {
	conv    storage.Conversation
	plan    storage.TaskPlan
	history []*storage.Message
	sources map[string]bool // presence means eligible, true means already reviewed
}

func loadTask(ctx context.Context, tx storage.Tx, id string, revision int64) (taskSource, error) {
	var s taskSource
	c, err := tx.Conversations().Get(ctx, id)
	if err != nil {
		return s, err
	}
	if c.SelectionRevision != revision {
		return s, apperr.New(apperr.CodeStaleSelection, "chat.stale_selection")
	}
	if active, err := tx.Runs().FindActiveByConversation(ctx, id); err != nil {
		return s, err
	} else if active != nil {
		return s, apperr.New(apperr.CodeRunBusy, "chat.run_busy")
	}
	s.conv = c
	msgs, err := tx.Messages().ListByConversation(ctx, id)
	if err != nil {
		return s, err
	}
	leaf := ""
	if c.ActiveLeafMessageID != nil {
		leaf = *c.ActiveLeafMessageID
	}
	branch, err := chat.WalkBranch(id, msgs, leaf)
	if err != nil {
		return s, err
	}
	s.plan, err = planForBranch(ctx, tx.Conversations(), id, branch)
	if err != nil {
		return s, err
	}
	s.sources, err = tx.Conversations().MemorySources(ctx, id)
	if err != nil {
		return s, err
	}
	// Never extract from an unanswered, failed or interrupted turn.
	history := eligibleHistory(append(branch, storage.Message{}))
	for i := 1; i < len(history); i++ {
		if history[i].Role == storage.RoleAssistant && history[i-1].Role == storage.RoleUser {
			s.history = append(s.history, history[i-1], history[i])
		}
	}
	return s, nil
}

func (m *Manager) taskSource(ctx context.Context, id string, rev int64) (taskSource, error) {
	var s taskSource
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		var err error
		s, err = loadTask(ctx, tx, id, rev)
		return err
	})
	return s, err
}

func (m *Manager) SaveTaskPlan(ctx context.Context, id string, rev int64, plan storage.TaskPlan) (storage.TaskPlan, error) {
	plan.Steps = append([]storage.PlanStep{}, plan.Steps...)
	if err := normalizePlan(&plan); err != nil {
		return storage.TaskPlan{}, err
	}
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		s, err := loadTask(ctx, tx, id, rev)
		if err != nil {
			return err
		}
		if plan.Revision != s.plan.Revision || plan.Anchor != s.plan.Anchor {
			return apperr.New(apperr.CodeRequestConflict, "task.plan_changed")
		}
		// The client may retain IDs from this branch or add new steps.
		// Never accept fabricated or duplicate IDs from a draft.
		ids := make(map[string]bool)
		for _, step := range s.plan.Steps {
			ids[step.ID] = true
		}
		for i := range plan.Steps {
			step := &plan.Steps[i]
			if step.ID == "" {
				step.ID = "step_" + uuid.NewString()
			} else if !ids[step.ID] {
				return apperr.New(apperr.CodeRequestConflict, "task.plan_changed")
			} else {
				delete(ids, step.ID)
			}
		}
		plan.ParentAnchor, plan.ParentRevision = s.plan.Anchor, s.plan.Revision
		plan.Revision++
		if s.conv.ActiveLeafMessageID != nil {
			plan.Anchor = *s.conv.ActiveLeafMessageID
		}
		return tx.Conversations().SavePlan(ctx, id, plan)
	})
	return plan, err
}

var privateNote = regexp.MustCompile(`(?i)密码|密钥|验证码|口令|令牌|password|api[ _-]?key|secret|bearer |access[ _-]?token|sk-[a-z0-9_-]{8,}|-----BEGIN`)

func advisorySource(raw string) bool {
	return raw != "" && !addressed(raw) && !strings.HasPrefix(raw, "/") && !privateNote.MatchString(raw)
}

func (s taskSource) candidate(msg *storage.Message, text string) (MemoryCandidate, bool) {
	decided, ok := s.sources[msg.ID]
	text = strings.TrimSpace(text)
	if !ok || decided || msg.Role != storage.RoleUser || !validText(text, 600) {
		return MemoryCandidate{}, false
	}
	raw := strings.TrimSpace(joinTextParts(msg.Parts))
	if !advisorySource(raw) || !strings.Contains(raw, text) {
		return MemoryCandidate{}, false
	}
	return MemoryCandidate{MessageID: msg.ID, Content: text}, true
}

type suggestedNote struct {
	Turn  int
	Quote string
}

// Resolve all suggestions against the exact subset of user turns that was
// supplied. The worker cannot assign an ID or write to the memory store.
func (s taskSource) verifyNotes(notes []suggestedNote, sources []*storage.Message, users []string, limit int) []MemoryCandidate {
	out := []MemoryCandidate{}
	seen := map[int]bool{}
	for _, note := range notes {
		i := note.Turn - 1
		if i < 0 || i >= len(users) || i >= len(sources) || seen[i] || !strings.Contains(users[i], note.Quote) {
			continue
		}
		if c, ok := s.candidate(sources[i], note.Quote); ok {
			seen[i] = true
			out = append(out, c)
			if len(out) >= limit {
				break
			}
		}
	}
	return out
}

func (m *Manager) TaskState(ctx context.Context, id string, rev int64) (TaskState, error) {
	s, err := m.taskSource(ctx, id, rev)
	if err != nil {
		return TaskState{}, err
	}
	out := TaskState{Plan: s.plan, Candidates: []MemoryCandidate{}}
	chatNote, pending := m.chatMemory(s)
	if pending {
		out.Candidates = append(out.Candidates, chatNote)
	}
	if next, ok := m.chatNextSteps(s); ok {
		out.NextSteps = &next
	}
	var sources []*storage.Message
	var users []string
	for i := len(s.history) - 2; i >= 0 && len(users) < 1024; i -= 2 {
		msg := s.history[i]
		if decided, ok := s.sources[msg.ID]; !ok || decided || msg.ID == chatNote.MessageID {
			continue
		}
		raw := strings.TrimSpace(joinTextParts(msg.Parts))
		if !advisorySource(raw) {
			continue
		}
		excerpt, _, _ := storage.TruncateUTF8(raw, 1024)
		users = append(users, excerpt)
		sources = append(sources, msg)
	}
	if len(users) == 0 {
		return out, nil
	}
	w, err := m.openAdvice(ctx)
	if err != nil {
		return TaskState{}, err
	}
	defer w.Close()
	var result struct{ Notes []suggestedNote }
	if err := decide(ctx, w, "memories", map[string]any{"users": users}, &result, nil); err != nil {
		return TaskState{}, err
	}
	out.Candidates = append(out.Candidates, s.verifyNotes(result.Notes, sources, users, 8-len(out.Candidates))...)
	return out, nil
}

// Approval is atomic with recording the decision. We re-check the source
// against this branch and derive the destination Bot from SQLite.
func (m *Manager) ReviewMemory(ctx context.Context, id string, rev int64, c MemoryCandidate, accept bool) error {
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		s, err := loadTask(ctx, tx, id, rev)
		if err != nil {
			return err
		}
		// A live chat proposal cannot be downgraded to a local rule
		// suggestion by omitting the handle on the way back.
		pending, live := m.chatMemory(s)
		if c.ProposalID != "" || c.ExpiresAtMS != 0 || live && pending.MessageID == c.MessageID {
			if !live || pending.ProposalID != c.ProposalID || pending.MessageID != c.MessageID || pending.Content != c.Content {
				return apperr.New(apperr.CodeStaleSelection, "task.memory_unavailable")
			}
		}
		for _, msg := range s.history {
			if msg.ID != c.MessageID {
				continue
			}
			note, ok := s.candidate(msg, c.Content)
			if !ok {
				break
			}
			if err := tx.Conversations().DecideMemory(ctx, id, msg.ID); err != nil {
				return err
			}
			if !accept {
				return nil
			}
			return StoreMemory(ctx, tx, storage.BotMemory{ID: "mem_" + uuid.NewString(), BotID: s.conv.BotID, Content: note.Content, SourceMessageID: msg.ID, ReplacesID: c.ReplacesID})
		}
		return apperr.New(apperr.CodeStaleSelection, "task.memory_unavailable")
	})
	if err == nil && c.ProposalID != "" {
		m.dismissDraftSlotAt(id, rev, c.ProposalID, proposalSlotMemory)
	}
	return err
}

// StoreMemory runs inside the caller's transaction, alongside the approval
// decision when applicable. A replacement never keeps a copy of old content.
func StoreMemory(ctx context.Context, tx storage.Tx, mem storage.BotMemory) error {
	notes, err := tx.Memories().ListByBot(ctx, mem.BotID)
	if err != nil {
		return err
	}
	for _, existing := range notes {
		if strings.TrimSpace(existing.Content) == mem.Content {
			if mem.ReplacesID != "" || mem.SourceMessageID == "" {
				return apperr.New(apperr.CodeRequestConflict, "task.duplicate_memory")
			}
			return nil
		}
	}
	if mem.ReplacesID != "" {
		if err := tx.Memories().Delete(ctx, mem.BotID, mem.ReplacesID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return apperr.New(apperr.CodeStaleSelection, "task.memory_unavailable")
			}
			return err
		}
	}
	return tx.Memories().Create(ctx, mem)
}
