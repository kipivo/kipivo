package agent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func TestModelCallUsesFinalToolSuffixAndRecordsFailure(t *testing.T) {
	ctx := t.Context()
	db, m, c := openTaskTest(t)
	a := provider.NewFixtureAdapter("work", provider.WithFixtureFailure(apperr.New(apperr.CodeRateLimited, "provider.retry_later")))
	spec, err := a.ResolveModel(ctx, provider.FixtureModelID)
	if err != nil {
		t.Fatal(err)
	}
	req := provider.Request{BranchLength: 5, Model: spec, MaxOutputTokens: 100,
		Snapshot: storage.ContextSnapshot{SummaryCount: 4, SummaryEndID: "covered", SummaryFingerprint: "digest"},
		Messages: []provider.TurnMessage{
			{Summary: true, Role: storage.RoleUser, Content: "notes"},
			{Role: storage.RoleAssistant, Content: "earlier-context"},
			{Role: storage.RoleUser, SourceID: "current", Content: "current-content"},
		}}
	ex := toolExchange{proposal: provider.ToolProposal{CallID: "external-call", ToolName: "lookup"}, content: "private-result"}
	next, err := buildNextToolStepRequest(ctx, a, req, "", []toolExchange{ex}, 10)
	if err != nil || len(next.Messages) != 3 {
		t.Fatal("expected only current exchange", err)
	}
	if out := m.record(a, c.ID, "", "tool_followup", 2).Stream(ctx, next, func(provider.StreamEvent) error { return nil }); out.Err == nil {
		t.Fatal("expected provider failure")
	}
	calls, err := db.Conversations().Calls(ctx, c.ID, 1)
	if err != nil || len(calls) != 1 || calls[0].Status != "failed" || calls[0].ErrorCode != string(apperr.CodeRateLimited) {
		t.Fatal("failure missing", err)
	}
	s := calls[0].Snapshot
	if s.SummaryCount != 0 || s.SummaryEndID != "" || s.SummaryFingerprint != "" || s.Omitted != 4 || len(s.MessageIDs) != 1 || s.MessageIDs[0] != "current" || s.ToolResults != 1 || len(s.ToolCallIDs) != 1 || s.ToolCallIDs[0] != "external-call" {
		t.Fatal("stale summary or incorrect tool references")
	}
	raw, _ := json.Marshal(calls)
	for _, content := range []string{"current-content", "private-result", "earlier-context"} {
		if strings.Contains(string(raw), content) {
			t.Fatal("request content persisted")
		}
	}
}

func TestIntentAuditExcludesDraft(t *testing.T) {
	ctx := t.Context()
	db, m, c := openTaskTest(t)
	a := provider.NewFixtureAdapter("intent", provider.WithFixtureChunks("ask"))
	m.RegisterAdapter(a)
	kind, err := m.SuggestIntentForConversation(ctx, c.ID, a.ID(), provider.FixtureModelID, "private-draft")
	if err != nil || kind != "ask" {
		t.Fatal(err)
	}
	calls, err := db.Conversations().Calls(ctx, c.ID, 1)
	if err != nil || len(calls) != 1 || calls[0].Kind != "intent" || calls[0].RunID != "" || len(calls[0].Snapshot.MessageIDs) != 0 {
		t.Fatal("wrong intent scope", err)
	}
	raw, _ := json.Marshal(calls)
	if strings.Contains(string(raw), "private-draft") {
		t.Fatal("draft persisted")
	}
}

type retryEndStore struct {
	storage.Store
	repo *retryEndRepo
}

func (s retryEndStore) Conversations() storage.ConversationRepository { return s.repo }

type retryEndRepo struct {
	storage.ConversationRepository
	attempts int
}

func (r *retryEndRepo) EndCall(ctx context.Context, c storage.ModelCall) error {
	r.attempts++
	if r.attempts == 1 {
		return errors.New("synthetic write failure")
	}
	return r.ConversationRepository.EndCall(ctx, c)
}

func TestCallFinalizationRetriesOnlyStorage(t *testing.T) {
	db, _, c := openTaskTest(t)
	repo := &retryEndRepo{ConversationRepository: db.Conversations()}
	a := provider.NewFixtureAdapter("test", provider.WithFixtureChunks("ok"))
	spec, err := a.ResolveModel(t.Context(), provider.FixtureModelID)
	if err != nil {
		t.Fatal(err)
	}
	recorder := recordedAdapter{Adapter: a, store: retryEndStore{db, repo}, conversation: c.ID, kind: "chat"}
	result := recorder.Stream(t.Context(), provider.Request{Model: spec, MaxOutputTokens: 100, Messages: []provider.TurnMessage{{Role: storage.RoleUser, Content: "hi"}}}, func(provider.StreamEvent) error { return nil })
	calls, err := repo.Calls(t.Context(), c.ID, 1)
	if err != nil || result.Err != nil || len(calls) != 1 || calls[0].Status != "completed" || a.CallCount() != 1 || repo.attempts != 2 {
		t.Fatal("finalization retried the model or lost status", err)
	}
}
