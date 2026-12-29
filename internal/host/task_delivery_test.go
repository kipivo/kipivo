package host

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"kipivo/internal/agent"
	"kipivo/internal/schedule"
)

func TestDirectScheduleAndDeliverBackToOriginalChat(t *testing.T) {
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(tmp, "project")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatal(err)
	}
	modelID := "99999999-9999-4999-8999-999999999999"
	rawModels, err := json.Marshal([]storedModel{{
		Profile: Profile{
			ID:            modelID,
			Name:          "Local",
			API:           "openai-completions",
			BaseURL:       "http://127.0.0.1:18080/v1",
			Model:         "gpt-test",
			ContextWindow: 32768,
		},
		Key: "sk-test",
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profile, "providers.json"), rawModels, 0o600); err != nil {
		t.Fatal(err)
	}

	confirmCalls := 0
	h := New(Runtime{
		Profile: profile,
	}, Dialogs{
		Pick: func(context.Context, bool, string) (string, error) { return project, nil },
		Confirm: func(context.Context, string, string, string, string) bool {
			confirmCalls++
			return false
		},
	})
	defer h.Close()

	ctx := t.Context()
	state, err := h.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	state, err = h.Account(ctx, state.Revision, "local", "en")
	if err != nil {
		t.Fatal(err)
	}
	state, err = h.Choose(ctx, state.Revision, "en")
	if err != nil {
		t.Fatal(err)
	}
	chatID := state.Active.ID
	if chatID <= 0 {
		t.Fatalf("expected active chat ID > 0, got %d", chatID)
	}

	// Simulate model calling propose_task with inMinutes=2 from this active chat.
	stream := agent.NewTranscript(func(Event) error { return nil })
	tool := tools{
		job: job{
			runtime: h.runtime,
			folder:  h.space.folder,
			source:  modelID,
			owner:   h.auth.owner(),
			chatID:  chatID,
		},
		emit: stream.Add,
	}
	status := tool.proposeTask(`{"title":"北京天气","goal":"查询北京当前天气","kind":"once","inMinutes":2}`)
	if status != "scheduled" {
		t.Fatalf("expected direct schedule status 'scheduled', got %q", status)
	}
	if confirmCalls != 0 {
		t.Fatalf("read-only while-open scheduled task must not prompt Confirm, got %d calls", confirmCalls)
	}

	store, err := h.runtime.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	q, err := store.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	if len(q.Items) != 1 || q.Items[0].ChatID != chatID || q.Items[0].RunAfterQuit {
		t.Fatalf("unexpected queued task: %+v", q.Items)
	}
	task := q.Items[0]
	if _, ok := schedule.Location(task.Zone); !ok {
		t.Fatalf("scheduled task has invalid zone %q", task.Zone)
	}

	// Complete the task with an answer and verify FollowTasks delivers it back to the chat.
	if err := store.finish(task, taskResult{answer: "北京今日晴，最高 5°C。"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.FollowTasks(ctx, state.Revision, ""); err != errGone {
		t.Fatalf("expected errGone (revision bump) after chat delivery, got %v", err)
	}

	updated, err := h.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(updated.Messages) != 1 {
		t.Fatalf("expected 1 delivered message in chat, got %d", len(updated.Messages))
	}
	got := updated.Messages[0]
	if got.Question != "北京天气" || got.Answer != "北京今日晴，最高 5°C。" {
		t.Fatalf("unexpected delivered exchange: %+v", got)
	}

	// Verify task is marked delivered and read, and won't duplicate on subsequent polls.
	q2, err := store.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	if !q2.Items[0].Delivered || q2.Items[0].Unread {
		t.Fatalf("expected task Delivered=true Unread=false, got %+v", q2.Items[0])
	}
	if _, err := h.FollowTasks(ctx, updated.Revision, ""); err != nil {
		t.Fatalf("subsequent FollowTasks failed: %v", err)
	}
	again, err := h.Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(again.Messages) != 1 {
		t.Fatalf("delivered task duplicated into chat: %d messages", len(again.Messages))
	}

	// High-risk RunAfterQuit task must still require native confirmation.
	_, err = h.Tasks(ctx, again.Revision, TaskRequest{
		Action:       "create",
		Title:        "Persistent task",
		Goal:         "run after quit",
		Provider:     modelID,
		Start:        time.Now().Add(time.Hour).UnixMilli(),
		RunAfterQuit: true,
		Locale:       "en",
	})
	if err != errAccess || confirmCalls != 1 {
		t.Fatalf("RunAfterQuit task should require Confirm and fail when denied: err=%v confirmCalls=%d", err, confirmCalls)
	}
}
