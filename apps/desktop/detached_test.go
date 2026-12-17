//go:build darwin || linux

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"testing"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func TestDetachedAdmission(t *testing.T) {
	a := windowTestAccount(t, func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, `{"user":{"id":"fixture"}}`) })
	h := a.host
	h.headless = true
	owner := preferenceOwner(a.baseURL, "fixture")
	ctx, stop := context.WithCancel(t.Context())
	ready := make(chan struct{})
	done := make(chan error, 1)
	go func() { done <- localrpc.Serve(ctx, h.root, a.daemonHandler(stop), func() { close(ready) }) }()
	select {
	case <-ready:
	case err := <-done:
		stop()
		t.Fatal(err)
	}
	defer func() {
		stop()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	call := func(method string, args ...any) json.RawMessage {
		t.Helper()
		b, err := localrpc.Call(ctx, h.root, owner, method, args...)
		if err != nil {
			t.Fatal(method, err)
		}
		return b
	}
	reject := func(method string, v any) {
		t.Helper()
		if _, err := localrpc.Call(ctx, h.root, owner, method, v); err == nil {
			t.Fatal("accepted", method)
		}
	}
	count := func(want int) {
		t.Helper()
		page, err := h.chat.listConversations(t.Context(), chat.ListInput{})
		if err != nil || len(page.Items) != want {
			t.Fatalf("conversations %d want %d err %v", len(page.Items), want, err)
		}
	}
	call("activate")
	req := localrpc.Run{Bot: "bot_default", Provider: provider.FixtureProviderID, Model: provider.FixtureModelID, Prompt: "offline", RequestID: uuid.NewString()}
	bad := req
	bad.Model = "missing"
	reject("run", bad)
	bad = req
	bad.RequestID = ""
	reject("run", bad)
	reject("retry", req)
	count(0)
	var initial wake
	if json.Unmarshal(call("watch", wakeCursor{}), &initial) != nil || !initial.Refresh {
		t.Fatal("missing initial cursor")
	}
	var wg sync.WaitGroup
	var replies [6]agent.DetachedReceipt
	for i := range replies {
		wg.Go(func() {
			b, e := localrpc.Call(ctx, h.root, owner, "run", req)
			if e != nil || json.Unmarshal(b, &replies[i]) != nil {
				t.Error("submit", e)
			}
		})
	}
	wg.Wait()
	h.chat.runs.(*agent.Manager).Wait()
	first := replies[0]
	for _, r := range replies {
		if r != first || r.RequestID != req.RequestID || r.RunID == "" {
			t.Fatal("duplicate admission")
		}
	}
	count(1)
	// One mount, two independent RPC subscribers. Repeating the old cursor
	// models dropping a reply. Neither subscriber can consume the other's hint.
	for range 2 {
		var started wake
		if json.Unmarshal(call("watch", initial.Cursor), &started) != nil || started.RunID != first.RunID || started.Seq != 1 || started.Kind != storage.EventRunStarted {
			t.Fatal("admission not independently visible")
		}
		var page storage.RunEventPage
		if json.Unmarshal(call("Chat.ReadRunPage", first.RunID, 0), &page) != nil || page.Reset || len(page.Events) == 0 || page.LastSeq != int64(len(page.Events)) || page.Status != storage.RunStatusCompleted {
			t.Fatal("missed completion after stale hint")
		}
	}
	verify := func() {
		t.Helper()
		for _, tc := range []struct {
			method string
			input  any
		}{{"receipt", req.RequestID}, {"retry", req}, {"run", req}} {
			var r agent.DetachedReceipt
			if json.Unmarshal(call(tc.method, tc.input), &r) != nil || r != first {
				t.Fatal("lost receipt", tc.method)
			}
		}
		result, e := h.chat.Query(t.Context(), ChatQuery{Calls: &CallListQuery{ConversationRef: ConversationRef{ConversationID: first.ConversationID}}})
		run, err := h.store.Runs().Get(ctx, first.RunID)
		if e != nil || err != nil || result.Calls == nil || len(result.Calls.Items) != 1 || run.Trigger != storage.TriggerScheduled || run.Status != storage.RunStatusCompleted {
			t.Fatal("expected one completed scheduled-scope dispatch", e, err, run.Status)
		}
	}
	verify()
	for _, mutate := range []func(*localrpc.Run){
		func(r *localrpc.Run) { r.Bot = "changed" }, func(r *localrpc.Run) { r.TokenLimit = 5000 }, func(r *localrpc.Run) { r.Prompt = "other" },
	} {
		changed := req
		mutate(&changed)
		reject("run", changed)
		reject("retry", changed)
	}
	if _, err := localrpc.Call(ctx, h.root, "other", "receipt", req.RequestID); err == nil {
		t.Fatal("cross-owner receipt")
	}
	call("lock")
	reject("watch", initial.Cursor)
	call("activate")
	var restored wake
	if json.Unmarshal(call("watch", initial.Cursor), &restored) != nil || !restored.Refresh || restored.Cursor.Mount == initial.Cursor.Mount {
		t.Fatal("mount reused a cursor")
	}
	verify()
	next := req
	next.RequestID = uuid.NewString()
	call("run", next)
	h.chat.runs.(*agent.Manager).Wait()
	count(2)
	call("Chat.BulkDeleteConversations", map[string][]string{"conversationIds": {first.ConversationID}})
	reject("receipt", req.RequestID)
	reject("retry", req)
	count(1)
}
