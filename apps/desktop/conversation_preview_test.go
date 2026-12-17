package main

import (
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage"
)

func TestPreviewConversationUsesSelectedBranchWithoutChangingIt(t *testing.T) {
	ctx := t.Context()
	bridge, _, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	initialConv, err := bridge.createConversation(chat.CreateInput{Title: "Weekly"})
	conv := initialConv.Conversation
	if err != nil {
		t.Fatal(err)
	}
	empty, err := bridge.previewConversation(t.Context(), conv.ID)
	if err != nil || empty.Title != "Weekly" || empty.ID != conv.ID || empty.BotName == "" || empty.Excerpt != "" || empty.Busy {
		t.Fatal("empty preview", err)
	}
	if err := bridge.saveDraft(conv.ID, "unsent"); err != nil {
		t.Fatal(err)
	}
	overlay := "local edit"
	root, reply, interrupted := "question", "original", "interrupted"
	for i, msg := range []storage.Message{
		{ID: root, Role: storage.RoleUser, CompletionState: storage.CompletionComplete, Parts: []storage.MessagePart{{Kind: storage.PartKindText, Content: "question"}}},
		{ID: reply, Role: storage.RoleAssistant, ParentMessageID: &root, LocalEdit: &overlay, CompletionState: storage.CompletionComplete, Parts: []storage.MessagePart{{Kind: storage.PartKindText, Content: "first "}, {Ordinal: 1, Kind: storage.PartKindText, Content: "reply"}}},
		{ID: "other", Role: storage.RoleAssistant, ParentMessageID: &root, CompletionState: storage.CompletionComplete, Parts: []storage.MessagePart{{Kind: storage.PartKindText, Content: "different branch"}}},
		{ID: interrupted, Role: storage.RoleAssistant, ParentMessageID: &reply, CompletionState: storage.CompletionInterrupted, Parts: []storage.MessagePart{{Kind: storage.PartKindText, Content: "partial"}}},
	} {
		msg.ConversationID = conv.ID
		msg.Position = int64(i + 1)
		msg.CreatedAt = time.Now().UTC()
		if err := db.Messages().Create(ctx, msg); err != nil {
			t.Fatal(err)
		}
	}
	rev, err := db.Conversations().UpdateSelection(ctx, conv.ID, &interrupted, conv.SelectionRevision)
	if err != nil {
		t.Fatal(err)
	}
	preview, err := bridge.previewConversation(t.Context(), conv.ID)
	if err != nil || preview.Excerpt != "first reply" {
		t.Fatal("preview did not use the latest completed original text", err)
	}
	after, err := db.Conversations().Get(ctx, conv.ID)
	if err != nil || after.SelectionRevision != rev || after.ActiveLeafMessageID == nil || *after.ActiveLeafMessageID != interrupted {
		t.Fatal("preview moved the selection", err)
	}
	if view, err := bridge.getConversation(t.Context(), conv.ID, true); err != nil || view.Composer == nil || view.Composer.Draft != "unsent" {
		t.Fatal("draft changed", err)
	}
	if active, err := db.Runs().ListActive(ctx); err != nil || len(active) != 0 {
		t.Fatal("preview started work", err)
	}
}

func TestPreviewConversationIsProfileLocal(t *testing.T) {
	a := testHost(t)
	activate := func(profile string) {
		t.Helper()
		if err := a.activate(a.windowContext(), preferenceOwner("https://test.invalid", profile)); err != nil {
			t.Fatal(err)
		}
	}
	activate("one")
	initialConv, err := a.host.chat.createConversation(chat.CreateInput{Title: "Local"})
	conv := initialConv.Conversation
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"", "conv_", "conv_unknown", "@" + conv.ID, conv.ID + " task"} {
		if _, err := a.host.chat.previewConversation(t.Context(), id); err == nil {
			t.Fatal("malformed ID accepted")
		}
	}
	a.deactivate()
	activate("two")
	if p, err := a.host.chat.previewConversation(t.Context(), conv.ID); err == nil || p != (ConversationPreview{}) {
		t.Fatal("cross-profile preview")
	}
}

func TestPreviewExcerptIsShortPlainText(t *testing.T) {
	parts := []storage.MessagePart{
		{Kind: storage.PartKindText, Content: strings.Repeat(" ", 180)},
		{Kind: storage.PartKindText, Content: strings.Repeat("字", 150)},
	}
	if got := previewExcerpt(parts); got != strings.Repeat("字", 140)+"…" {
		t.Fatal("excerpt was not bounded at a rune boundary")
	}
	if got := previewExcerpt(parts[:1]); got != "" {
		t.Fatal("empty message treated as quotable")
	}
}
