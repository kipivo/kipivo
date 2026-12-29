package desktop

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"kipivo/internal/host"
)

func TestSessionFeedAndScope(t *testing.T) {
	runtime := host.Runtime{Profile: filepath.Join(t.TempDir(), ".kipivo", "test")}
	session := NewSession(runtime, host.Dialogs{})
	defer session.Close()
	other := NewSession(runtime, host.Dialogs{})
	defer other.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	state, err := session.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	state, err = session.Account(ctx, state.Revision, "local", "en")
	if err != nil {
		t.Fatal(err)
	}
	peer, err := other.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	index, err := session.WatchTasks(ctx, state.Revision, "")
	if err != nil || index.Cursor == "" || index.Unread != 0 {
		t.Fatal("no initial index", err)
	}
	type result struct {
		index host.TaskIndex
		err   error
	}
	done := make(chan result, 2)
	wait := func() {
		next, e := session.WatchTasks(ctx, state.Revision, index.Cursor)
		done <- result{next, e}
	}
	go wait()
	go wait()
	req := host.TaskRequest{Action: "template-save", Title: "A", Goal: "Example"}
	list, err := other.Tasks(ctx, peer.Revision, req)
	if err != nil || list.Receipt == nil || list.Receipt.RequestID == "" || len(list.Templates) != 1 || list.Receipt.ResourceID != list.Templates[0].ID {
		t.Fatal("no receipt", err)
	}
	for range 2 {
		r := <-done
		if r.err != nil || r.index.Cursor != list.Cursor || r.index.Cursor == index.Cursor || len(r.index.Items) != 0 {
			t.Fatal("reader did not see the same revision", r.err)
		}
	}
	req.RequestID = list.Receipt.RequestID
	repeated, err := other.Tasks(ctx, peer.Revision, req)
	if err != nil || repeated.Receipt == nil || repeated.Receipt.RequestID != req.RequestID || len(repeated.Templates) != 1 || repeated.Cursor != list.Cursor {
		t.Fatal("duplicate template admission", err)
	}
	index.Cursor = list.Cursor
	go wait()
	updated, err := session.Open(ctx)
	if err != nil || updated.Revision == state.Revision {
		t.Fatal("reopen", err)
	}
	if r := <-done; r.err != errChanged {
		t.Fatal("stale subscription survived", r.err)
	}
	latest, err := session.WatchTasks(ctx, updated.Revision, "")
	if err != nil || latest.Cursor != list.Cursor {
		t.Fatal("snapshot reset failed", err)
	}
	cancelled, stop := context.WithCancel(ctx)
	stop()
	if _, err = session.WatchTasks(cancelled, updated.Revision, latest.Cursor); err != context.Canceled {
		t.Fatal("cancellation", err)
	}
}

func TestSessionCloseEndsTaskFeed(t *testing.T) {
	runtime := host.Runtime{Profile: filepath.Join(t.TempDir(), ".kipivo", "test")}
	session := NewSession(runtime, host.Dialogs{})
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	state, err := session.Open(ctx)
	if err != nil {
		session.Close()
		t.Fatal(err)
	}
	state, err = session.Account(ctx, state.Revision, "local", "en")
	if err != nil {
		session.Close()
		t.Fatal(err)
	}
	index, err := session.WatchTasks(ctx, state.Revision, "")
	if err != nil {
		session.Close()
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := session.WatchTasks(ctx, state.Revision, index.Cursor)
		done <- err
	}()
	session.Close()
	if err := <-done; err != errChanged {
		t.Fatal("closing a session must end the subscription", err)
	}
	if _, err := session.WatchTasks(ctx, state.Revision, ""); err != errChanged {
		t.Fatal("closed session allowed a new subscription", err)
	}
}

func TestSessionProjection(t *testing.T) {
	first := host.TaskIndex{Cursor: "a", Items: []host.Task{{ID: "keep"}, {ID: "drop"}}}
	delta := host.TaskDelta{From: "a", Cursor: "b", Order: []string{"new", "keep"}, Items: []host.Task{{ID: "new", Unread: true}}, WorkspaceIDs: []string{"keep"}, Unread: 1}
	next, ok := reduce(first, delta)
	if !ok || len(next.Items) != 2 || next.Items[0].ID != "new" || next.Items[1].ID != "keep" || next.Unread != 1 {
		t.Fatal("did not merge latest entries")
	}
	if _, ok := reduce(next, delta); ok {
		t.Fatal("accepted stale delta")
	}
	delta.Reset = true
	if _, ok := reduce(first, delta); ok {
		t.Fatal("mixed a reset with the old project")
	}
	delta.Order = []string{"new"}
	if n, ok := reduce(first, delta); !ok || len(n.Items) != 1 {
		t.Fatal("snapshot reset failed")
	}
}
