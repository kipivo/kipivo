package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func testHost(t *testing.T) *Account {
	t.Helper()
	stores := map[string]provider.CredentialStore{}
	h := &workspaceHost{root: t.TempDir(), credentials: func(service string) provider.CredentialStore {
		if stores[service] == nil {
			stores[service] = provider.NewMemoryCredentialStore()
		}
		return stores[service]
	}}
	a := &Account{host: h}
	t.Cleanup(a.shutdown)
	return a
}

func TestFailedWorkspaceReplacementLocksPreviousMount(t *testing.T) {
	a := testHost(t)
	h := a.host
	first := preferenceOwner("https://test.invalid", "first")
	second := preferenceOwner("https://test.invalid", "second")
	// These method values are bound once, before any profile is active.
	list := h.methods()["Bots.ListBots"]
	assertCount := func(want int) {
		t.Helper()
		result, err := list(t.Context(), nil)
		bots, ok := result.([]storage.BotView)
		if err != nil || !ok || len(bots) != want {
			t.Fatalf("expected %d bots on current mount, got %d (%v)", want, len(bots), err)
		}
	}
	if err := a.activate(a.windowContext(), first); err != nil {
		t.Fatal(err)
	}
	if _, err := h.bots.SaveBot(SaveBotInput{Name: "Private"}); err != nil {
		t.Fatal(err)
	}
	assertCount(2)
	feed := h.events
	lock, err := sqlite.Open(t.Context(), filepath.Join(h.root, "profiles", second))
	if err != nil {
		t.Fatal(err)
	}
	err = a.activate(a.windowContext(), second)
	if closeErr := lock.Close(); closeErr != nil {
		t.Fatal(closeErr)
	}
	if err == nil || a.active.Load() != nil || h.owner != "" || h.runtime != nil || a.queue != nil {
		t.Fatal("failed replacement left a profile mounted or authorized")
	}
	if _, err := feed.next(t.Context(), first, wakeCursor{}); err != localrpc.ErrUnavailable {
		t.Fatal("prior subscription survived replacement", err)
	}
	if _, err := list(t.Context(), nil); err == nil {
		t.Fatal("route retained the previous profile")
	}
	if err := a.activate(a.windowContext(), first); err != nil {
		t.Fatal(err)
	}
	assertCount(2)
	if err := a.activate(a.windowContext(), second); err != nil {
		t.Fatal(err)
	}
	assertCount(1)
}

func TestAccountWorkspaces(t *testing.T) {
	a := testHost(t)
	h := a.host
	legacy := filepath.Join(h.root, "kipivo.db")
	if err := os.WriteFile(legacy, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	first := preferenceOwner("https://one.invalid", "alice")
	if err := a.activate(a.windowContext(), first); err != nil {
		t.Fatal(err)
	}
	dir := h.chat.dataDir
	db := h.runtime.Store
	if h.tasks.runs == nil || h.tasks.runs != h.chat.runs || h.tasks.store != db {
		t.Fatal("task bridge has a separate workspace")
	}
	if err := a.activate(a.windowContext(), first); err != nil || h.runtime.Store != db {
		t.Fatal("refresh replaced the workspace")
	}
	initialConv, err := h.chat.createConversation(chat.CreateInput{})
	conv := initialConv.Conversation
	if err != nil {
		t.Fatal(err)
	}
	selection := PlanSelection{ConversationID: conv.ID, Revision: conv.SelectionRevision}
	state := TaskQuery{State: &selection}
	saved, err := h.tasks.Invoke(t.Context(), TaskCommand{Save: &PlanSave{PlanSelection: selection, Plan: &storage.TaskPlan{Goal: "private", Steps: []storage.PlanStep{{Text: "only here"}}}}})
	if err != nil || saved.Save == nil || saved.Save.Revision != 1 {
		t.Fatal("could not store private plan", err)
	}
	if err = h.chat.saveDraft(conv.ID, "sample"); err != nil {
		t.Fatal(err)
	}
	if _, err = h.chat.addTextAttachment(AddTextAttachmentInput{ConversationID: conv.ID, Name: "sample.txt", Content: "sample"}); err != nil {
		t.Fatal(err)
	}
	if err = h.providers.creds.Put(context.Background(), "test", "fixture"); err != nil {
		t.Fatal(err)
	}
	if _, err = h.bots.SaveBot(SaveBotInput{Name: "Private"}); err != nil {
		t.Fatal(err)
	}
	if _, err = h.bots.SetBotWebPermission(SetBotScopedWebPermissionInput{BotID: conv.BotID, Capability: "web_search", Enabled: false}); err != nil {
		t.Fatal(err)
	}
	if _, err = h.schedules.Invoke(t.Context(), ScheduleCommand{Cron: &CreateScheduleInput{Name: "Private", CronExpr: "0 9 * * *", Timezone: "UTC", Prompt: "sample"}}); err != nil {
		t.Fatal(err)
	}
	if _, err = a.queue.EnqueuePut(first, "dark", 0); err != nil {
		t.Fatal(err)
	}
	h.schedules.notifications.Store(true)
	a.deactivate()
	if h.runtime != nil || h.schedules.service != nil || a.active.Load() != nil || a.queue != nil {
		t.Fatal("workspace still mounted")
	}
	if _, err := h.tasks.Query(t.Context(), state); err == nil || h.tasks.store != nil || h.tasks.runs != nil || h.tasks.changed != nil {
		t.Fatal("task bridge retained a session after sign out")
	}
	unlocked, err := sqlite.Open(context.Background(), dir)
	if err != nil {
		t.Fatal("prior workspace is locked", err)
	}
	if err = unlocked.Close(); err != nil {
		t.Fatal(err)
	}
	for _, other := range []string{preferenceOwner("https://one.invalid", "bob"), preferenceOwner("https://two.invalid", "alice")} {
		if err = a.activate(a.windowContext(), other); err != nil {
			t.Fatal(err)
		}
		list, err := h.bots.ListBots()
		if err != nil || len(list) != 1 {
			t.Fatal("unexpected bots", err)
		}
		if !list[0].WebSearch {
			t.Fatal("cross-profile revocation", err)
		}
		overview, err := h.schedules.Query(t.Context(), ScheduleQuery{Overview: &ScheduleList{}})
		if err != nil || len(overview.Overview.Items) != 0 {
			t.Fatal("cross-profile schedule", err)
		}
		if len(a.queue.Pending(first)) != 0 {
			t.Fatal("cross-profile queue")
		}
		if h.chat.dataDir == dir || overview.Overview.Notifications || a.selectNotification(first+":occ_test") {
			t.Fatal("another profile inherited local state")
		}
		if list, err := h.chat.listConversations(t.Context(), chat.ListInput{}); err != nil || len(list.Items) != 0 {
			t.Fatal("another profile inherited conversations", err)
		}
		if _, err := h.chat.getConversation(t.Context(), conv.ID, false); err == nil {
			t.Fatal("cross-profile lookup")
		}
		if _, err := h.tasks.Query(t.Context(), state); err == nil || h.tasks.runs != h.chat.runs || h.tasks.store != h.runtime.Store {
			t.Fatal("cross-profile task lookup")
		}
		if has, _ := h.providers.creds.Has(context.Background(), "test"); has {
			t.Fatal("cross-profile credentials")
		}
		a.deactivate()
	}
	if err = a.activate(a.windowContext(), first); err != nil {
		t.Fatal(err)
	}
	if overview, err := h.schedules.Query(t.Context(), ScheduleQuery{Overview: &ScheduleList{}}); err != nil || len(overview.Overview.Items) != 1 {
		t.Fatal("missing original schedule", err)
	}
	if list, err := h.bots.ListBots(); err != nil || len(list) != 2 || !list[0].IsDefault || list[0].WebSearch {
		t.Fatal("missing original revocation", err)
	}
	if len(a.queue.Pending(first)) != 1 {
		t.Fatal("missing original queue")
	}
	view, err := h.chat.getConversation(t.Context(), conv.ID, true)
	if err != nil || view.Composer == nil || view.Composer.Draft != "sample" {
		t.Fatal("missing original draft", err)
	}
	if len(view.Composer.Attachments) != 1 {
		t.Fatal("missing attachment", err)
	}
	if has, _ := h.providers.creds.Has(context.Background(), "test"); !has {
		t.Fatal("missing original credential")
	}
	if b, err := os.ReadFile(legacy); err != nil || string(b) != "untouched" {
		t.Fatal("legacy database changed")
	}
}

func TestWorkspaceGateDrainsActiveCalls(t *testing.T) {
	a := testHost(t)
	first := preferenceOwner("https://one.invalid", "alice")
	if err := a.activate(a.windowContext(), first); err != nil {
		t.Fatal(err)
	}
	entered, leave, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	go func() {
		_, _ = a.requireSession(context.Background(), mygo.CallInfo{Method: "Chat.Query"}, func(context.Context) (any, error) {
			close(entered)
			<-leave
			return a.host.chat.listConversations(t.Context(), chat.ListInput{})
		})
	}()
	<-entered
	go func() { a.deactivate(); close(done) }()
	deadline := time.Now().Add(time.Second)
	for a.active.Load() != nil && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	select {
	case <-done:
		t.Error("closed store while a call was in flight")
	default:
	}
	close(leave)
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("workspace did not close")
	}
}
