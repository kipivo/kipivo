package main

import (
	"context"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage"
)

func TestWorkspaceSubscriptionJoinsInFlightDelivery(t *testing.T) {
	feed := newWakeStream()
	defer feed.close()
	host := workspaceHost{workspaceMount: workspaceMount{owner: "owner", events: feed}}
	entered := make(chan wake, 1)
	exited := make(chan struct{})
	stop := host.subscribe(func(ctx context.Context, ev wake) {
		entered <- ev
		<-ctx.Done()
		close(exited)
	})
	// Publish without waiting for the reader goroutine to be scheduled.
	feed.publish(wake{Owner: "owner", Occurrence: "first"})
	select {
	case ev := <-entered:
		if ev.Occurrence != "first" {
			t.Error("lost the first schedule result")
		}
	case <-time.After(2 * time.Second):
		t.Error("reader missed the first wake")
	}
	stop()
	select {
	case <-exited:
	default:
		t.Error("unmount returned before delivery finished")
	}
}

func TestSidebarWakesOnlyAfterCommittedChanges(t *testing.T) {
	a := testHost(t)
	h := a.host
	h.headless = true
	owner := preferenceOwner("https://fixture.invalid", "sidebar")
	if err := a.activateBackground(t.Context(), owner); err != nil {
		t.Fatal(err)
	}
	cursor := h.events.position()
	expectRefresh := func() {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		event, err := h.events.next(ctx, owner, cursor)
		if err != nil || !event.Refresh || event.RunID != "" || event.Cursor.Position != cursor.Position+1 {
			t.Fatal("missing conversation refresh", err)
		}
		cursor = event.Cursor
	}
	created, err := h.chat.Invoke(t.Context(), ChatCommand{Create: &chat.CreateInput{}})
	if err != nil {
		t.Fatal(err)
	}
	expectRefresh()
	id := created.Create.Conversation.ID
	if _, err := h.chat.Invoke(t.Context(), ChatCommand{Update: &chat.UpdateConversationInput{ConversationID: id, Title: new("")}}); err == nil {
		t.Fatal("empty title accepted")
	}
	if err := h.chat.saveDraft(id, "draft"); err != nil {
		t.Fatal(err)
	}
	if h.events.position() != cursor {
		t.Fatal("failed change or private draft invalidated the sidebar")
	}
	if _, err := h.chat.Invoke(t.Context(), ChatCommand{Update: &chat.UpdateConversationInput{ConversationID: id, Title: new("updated")}}); err != nil {
		t.Fatal(err)
	}
	expectRefresh()
	if err := h.runtime.Store.Messages().Create(t.Context(), storage.Message{
		ID: "branch", ConversationID: id, Role: storage.RoleUser, Position: 1, CompletionState: storage.CompletionComplete,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.chat.Invoke(t.Context(), ChatCommand{Select: &chat.SelectBranchInput{
		ConversationID: id, TargetMessageID: "branch", ExpectedRevision: created.Create.Conversation.SelectionRevision,
	}}); err != nil {
		t.Fatal(err)
	}
	expectRefresh()
	if _, err := h.chat.BulkDeleteConversations(chat.BulkDeleteConversationsInput{ConversationIDs: []string{id}}); err != nil {
		t.Fatal(err)
	}
	expectRefresh()
}
