package agent

import (
	"context"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func TestPlanBudgetAndImmutableHistory(t *testing.T) {
	db, m, c := openTaskTest(t)
	ctx := t.Context()
	spec := provider.ModelSpec{ProviderID: "small", ModelID: "gpt-4o-mini", Capabilities: provider.Capabilities{ContextWindow: 2048, MaxOutputTokens: 1024}}
	a := provider.NewOpenAIAdapter(provider.OpenAIConfig{ID: "small", Models: []provider.ModelSpec{spec}})
	m.RegisterAdapter(a)
	p := storage.TaskPlan{Goal: "confirm"}
	for range 8 {
		p.Steps = append(p.Steps, storage.PlanStep{Text: strings.Repeat("步", 130)})
	}
	p.Steps[1].Text = "NEXT"
	p.Steps[1].InProgress = true
	first, err := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, p)
	if err != nil {
		t.Fatal(err)
	}
	view, err := m.Preview(ctx, c.ID, a.ID(), spec.ModelID, "ok")
	if err != nil || view.PlanView != "next" || view.Counter != "o200k_base" || view.EstimatedTokens > 768 || view.InputCapacity != 768 || !strings.Contains(view.Instructions, "NEXT") || strings.Contains(view.Instructions, "步") {
		t.Fatal("invalid partial plan", err)
	}
	first.Steps[0].InProgress = true
	if _, err = m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, first); err == nil {
		t.Fatal("accepted two active steps")
	}
	first.Steps[0].InProgress = false
	first.Steps[1].InProgress = false
	first.Steps[1].Done = true
	second, err := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, first)
	if err != nil || second.ParentRevision != 1 || second.Revision != 2 || second.Steps[1].ID == "" || second.Steps[1].ID != first.Steps[1].ID {
		t.Fatal("lost revision or identity", err)
	}
	earlier, err := db.Conversations().PlanVersion(ctx, c.ID, second.ParentAnchor, second.ParentRevision)
	if err != nil || len(earlier.Steps) != 8 || earlier.Steps[1].Done || !earlier.Steps[1].InProgress {
		t.Fatal("prior plan overwritten", err)
	}
	if _, err = m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, first); err == nil {
		t.Fatal("stale edit accepted")
	}
	second.Steps[0].ID = second.Steps[1].ID
	if _, err = m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, second); err == nil {
		t.Fatal("duplicate step identity")
	}
	if _, err = m.Preview(ctx, c.ID, a.ID(), spec.ModelID, strings.Repeat("12345678 ", 500)); errorCodeOr(err, "") != apperr.CodeContextOverflow {
		t.Fatal("pinned message cut", err)
	}
}

func TestFollowUpKeepsExchangeBeforeOptionalLayers(t *testing.T) {
	ctx := t.Context()
	a := provider.NewOpenAIAdapter(provider.OpenAIConfig{ID: "test"})
	core := provider.Request{Instructions: "pinned", Model: provider.ModelSpec{Capabilities: provider.Capabilities{ContextWindow: 2048, MaxOutputTokens: 1024}}, Messages: []provider.TurnMessage{{Role: storage.RoleUser, Content: "question"}}}
	mems := []storage.BotMemory{{ID: "new", Content: "second"}, {ID: "old", Content: "first"}}
	files := []storage.Attachment{{ID: "file", Name: "note", Excerpt: strings.Repeat("a", 8000)}}
	w, err := openPolicy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	req, views, err := selectLayers(ctx, w, a.EstimateTokens, core, storage.TaskPlan{Goal: "goal"}, mems, files, false, requestScope{})
	if err != nil || req.Snapshot.AttachmentTrimmed != 1 || len(req.Snapshot.MemoryIDs) != 2 || strings.Index(req.Instructions, "first") > strings.Index(req.Instructions, "second") {
		t.Fatal("invalid initial budget", err)
	}
	ex := toolExchange{proposal: provider.ToolProposal{CallID: "id", ToolName: "check"}, content: strings.Repeat("z", 2520)}
	next, err := buildNextToolStepRequest(ctx, a, req, "", []toolExchange{ex}, 768, views...)
	if err != nil || len(next.Messages) != 3 || next.Messages[2].ToolCallID != "id" || next.Messages[2].Content != ex.content || !strings.Contains(next.Instructions, "pinned") || next.Snapshot.MemoryOmitted != 2 || next.Snapshot.AttachmentOmitted != 1 || len(next.Snapshot.AttachmentIDs) != 0 {
		t.Fatal("did not shed optional layers", err)
	}
	ex.content = strings.Repeat("z", 4000)
	if _, err = buildNextToolStepRequest(ctx, a, req, "", []toolExchange{ex}, 768, views...); errorCodeOr(err, "") != apperr.CodeContextOverflow {
		t.Fatal("required exchange was cut")
	}
}

func TestCorrectionIsAtomicAndRevokesUnsentRequest(t *testing.T) {
	db, m, c := openTaskTest(t)
	ctx := t.Context()
	if err := db.Memories().Create(ctx, storage.BotMemory{ID: "old", BotID: c.BotID, Content: "旧格式"}); err != nil {
		t.Fatal(err)
	}
	result := taskTurnForTest(t, m, c, "请记住：统一用新格式。", "")
	rev := result.Conversation.SelectionRevision
	s, err := m.TaskState(ctx, c.ID, rev)
	if err != nil || len(s.Candidates) != 1 {
		t.Fatal("missing candidate")
	}
	candidate := s.Candidates[0]
	if err = db.Bots().Create(ctx, storage.Bot{ID: "other", Name: "other"}); err != nil {
		t.Fatal(err)
	}
	if err = db.Memories().Create(ctx, storage.BotMemory{ID: "foreign", BotID: "other", Content: "other"}); err != nil {
		t.Fatal(err)
	}
	candidate.ReplacesID = "foreign"
	if err = m.ReviewMemory(ctx, c.ID, rev, candidate, true); err == nil {
		t.Fatal("replaced another bot's memory")
	}
	candidate.ReplacesID = "old"
	if err = m.ReviewMemory(ctx, c.ID, rev, candidate, true); err != nil {
		t.Fatal("approval lost after stale replacement", err)
	}
	notes, err := db.Memories().ListByBot(ctx, c.BotID)
	if err != nil || len(notes) != 1 || notes[0].ReplacesID != "old" || notes[0].SourceMessageID != candidate.MessageID || notes[0].ID == "old" {
		t.Fatal("missing source or replacement")
	}
	preview, err := m.Preview(ctx, c.ID, "work", provider.FixtureModelID, "ok")
	if err != nil || strings.Contains(preview.Instructions, "旧格式") || !strings.Contains(preview.Instructions, "新格式") {
		t.Fatal("stale note projected", err)
	}
	a := provider.NewFixtureAdapter("script")
	for _, id := range []string{"old", "foreign"} {
		req := provider.Request{Snapshot: storage.ContextSnapshot{MemoryIDs: []string{id}}}
		out := m.record(a, c.ID, "", "chat", 1).Stream(ctx, req, func(provider.StreamEvent) error { return nil })
		if out.Err == nil || out.Err.Code != apperr.CodeContextChanged || a.CallCount() != 0 {
			t.Fatal("dispatched stale request")
		}
	}
	if err = db.Memories().Delete(ctx, c.BotID, notes[0].ID); err != nil {
		t.Fatal(err)
	}
	notes, err = db.Memories().ListByBot(ctx, c.BotID)
	if err != nil || len(notes) != 0 {
		t.Fatal("deleted memory resurrected")
	}
}

func buildNextToolStepRequest(
	runCtx context.Context,
	adapter provider.Adapter,
	req provider.Request,
	assistantText string,
	stepExchanges []toolExchange,
	inputCap int,
	views ...planView,
) (provider.Request, error) {
	w, err := openPolicy(runCtx)
	if err != nil {
		return provider.Request{}, err
	}
	defer w.Close()
	return nextToolRequest(w, runCtx, adapter, req, assistantText, stepExchanges, inputCap, views...)
}
