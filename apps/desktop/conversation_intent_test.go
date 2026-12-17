package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func TestSuggestConversationIntentIsReadOnlyAndProfileLocal(t *testing.T) {
	ctx := t.Context()
	bridge, mgr, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	adapter := provider.NewFixtureAdapter("configured", provider.WithFixtureChunks("quo", "te"))
	mgr.RegisterAdapter(adapter)
	create := func() storage.Conversation {
		t.Helper()
		initialConv, err := bridge.createConversation(chat.CreateInput{Title: "private-title"})
		conv := initialConv.Conversation
		if err != nil {
			t.Fatal(err)
		}
		return conv
	}
	current, target, empty := create(), create(), create()
	if err := bridge.saveDraft(current.ID, "private-draft"); err != nil {
		t.Fatal(err)
	}
	msg := storage.Message{ID: "msg", ConversationID: target.ID, Role: storage.RoleUser, CompletionState: storage.CompletionComplete, Position: 1, CreatedAt: time.Now().UTC(), Parts: []storage.MessagePart{{Kind: storage.PartKindText, Content: "private-excerpt"}}}
	if err := db.Messages().Create(ctx, msg); err != nil {
		t.Fatal(err)
	}
	revision, err := db.Conversations().UpdateSelection(ctx, target.ID, &msg.ID, target.SelectionRevision)
	if err != nil {
		t.Fatal(err)
	}
	input := ConversationIntentInput{CurrentID: current.ID, TargetID: target.ID, ProviderID: adapter.ID(), ModelID: provider.FixtureModelID, Task: "提炼重点"}
	for _, tc := range []struct{ name, from, to string }{
		{"self", current.ID, current.ID},
		{"empty", current.ID, empty.ID},
		{"missing source", "missing", target.ID},
		{"missing target", current.ID, "conv_550e8400-e29b-41d4-a716-446655440000"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			in := input
			in.CurrentID, in.TargetID = tc.from, tc.to
			if mode, err := bridge.suggestConversationIntent(in); err == nil || mode != "ask" || adapter.CallCount() != 0 {
				t.Fatal("invalid conversation allowed classification")
			}
		})
	}
	if mode, err := bridge.suggestConversationIntent(input); err != nil || mode != "quote" || adapter.CallCount() != 1 {
		t.Fatal("missing model suggestion")
	}
	req := adapter.LastRequest()
	if req == nil || len(req.Tools) != 0 || len(req.Messages) != 1 || req.Messages[0].Role != storage.RoleUser || req.MaxOutputTokens != 512 {
		t.Fatal("expected a single bounded text-only request")
	}
	var text string
	if json.Unmarshal([]byte(req.Messages[0].Content), &text) != nil || text != input.Task {
		t.Fatal("unexpected model input")
	}
	raw, _ := json.Marshal(req)
	for _, secret := range []string{current.ID, target.ID, "private-"} {
		if strings.Contains(string(raw), secret) {
			t.Fatal("workspace data leaked to model")
		}
	}
	if view, err := bridge.getConversation(current.ID, true); err != nil || view.Composer == nil || view.Composer.Draft != "private-draft" {
		t.Fatal("draft changed")
	}
	if msgs, err := db.Messages().ListByConversation(ctx, current.ID); err != nil || len(msgs) != 0 {
		t.Fatal("sent a message")
	}
	if c, err := db.Conversations().Get(ctx, target.ID); err != nil || c.SelectionRevision != revision {
		t.Fatal("modified target")
	}
	if runs, err := db.Runs().ListActive(ctx); err != nil || len(runs) != 0 {
		t.Fatal("started a run")
	}
}
