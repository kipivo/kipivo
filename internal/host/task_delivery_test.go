package host

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo/internal/agent"
	"kipivo/internal/schedule"
	"kipivo/internal/testcore"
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
	projectDir := filepath.Join(tmp, "project")
	if err := os.MkdirAll(projectDir, 0o700); err != nil {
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
		Pick: func(context.Context, bool, string) (string, error) { return projectDir, nil },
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

func TestScheduledTaskWebSearchFollowsChatAndSeparatesToolText(t *testing.T) {
	coreBin := testcore.Binary(t)
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(tmp, "kipivo", "development")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatal(err)
	}
	projectDir := filepath.Join(tmp, "project")
	if err := os.MkdirAll(projectDir, 0o700); err != nil {
		t.Fatal(err)
	}

	const deviceToken = "desktop_schedtesttoken123"
	var searchCalls atomic.Int32
	siteSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/desktop/web-search" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+deviceToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		searchCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprint(w, `{"type":"text","results":[{"title":"北京天气","url":"https://weather.example.test/beijing","snippet":"北京今日晴，最高6°C","summary":"北京今日晴，最高6°C，最低-7°C","authority":3}]}`)
	}))
	defer siteSrv.Close()

	var modelCalls atomic.Int32
	var sawWebSearchTool atomic.Bool
	var sawLanguageRule atomic.Bool
	modelSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content any    `json:"content"`
			} `json:"messages"`
			Tools []struct {
				Function struct {
					Name string `json:"name"`
				} `json:"function"`
			} `json:"tools"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		for _, tool := range body.Tools {
			if tool.Function.Name == "web_search" {
				sawWebSearchTool.Store(true)
			}
		}
		for _, m := range body.Messages {
			if m.Role == "system" {
				if text, ok := m.Content.(string); ok && strings.Contains(text, "Always write your entire reply in the same language as the user's message") {
					sawLanguageRule.Store(true)
				}
			}
		}
		call := modelCalls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		if call == 1 {
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"I'll look up the current live conditions in Beijing.\"}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_ws_1\",\"type\":\"function\",\"function\":{\"name\":\"web_search\",\"arguments\":\"{\\\"query\\\":\\\"Beijing weather\\\"}\"}}]}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"finish_reason\":\"tool_calls\"}]}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			return
		}
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"## Beijing Weather\\nSunny, high 6°C, low -7°C.\"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"finish_reason\":\"stop\"}]}\n\n")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer modelSrv.Close()

	modelID := "88888888-8888-4888-8888-888888888888"
	rawModels, err := json.Marshal([]storedModel{{
		Profile: Profile{
			ID:            modelID,
			Name:          "OpenAI Non-DeepSeek",
			API:           "openai-completions",
			BaseURL:       modelSrv.URL + "/v1",
			Model:         "gpt-5-mini",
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

	r := Runtime{
		Profile: profile,
		Core:    coreBin,
		Site:    siteSrv.URL,
	}
	site := issuer(siteOrigin(r.Site, true))
	acct := &deviceAccount{runtime: r, site: site}
	if err := acct.replaceToken("", deviceToken); err != nil {
		t.Fatalf("save device token: %v", err)
	}

	dir, err := project(projectDir, profile)
	if err != nil {
		t.Fatal(err)
	}
	store, err := r.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	task := savedTask{
		Task: Task{
			ID:           randomID(),
			Title:        "Check Beijing weather",
			Project:      filepath.Base(projectDir),
			Model:        "OpenAI Non-DeepSeek",
			Status:       taskQueued,
			Created:      time.Now().UnixMilli(),
			Start:        time.Now().Add(-time.Second).UnixMilli(),
			Updated:      time.Now().UnixMilli(),
			Zone:         "+08:00",
			RunAfterQuit: false,
			ChatID:       1,
		},
		Owner:      "user-123",
		projectRef: dir.reference(),
		Provider:   modelID,
		Goal:       "Check Beijing weather",
		WebSearch:  true,
	}
	if err := store.edit(func(q *queue) (bool, error) {
		_, err := q.enqueue(task.Owner, task)
		return err == nil, err
	}); err != nil {
		t.Fatal(err)
	}
	releaseWindow, err := lockProfileFile(store.windowPath(task.Owner), lockOptions{shared: true})
	if err != nil {
		t.Fatalf("lock active window: %v", err)
	}
	defer releaseWindow()

	if err := r.RunService(t.Context()); err != nil {
		t.Fatalf("RunService failed: %v", err)
	}

	if !sawWebSearchTool.Load() {
		t.Fatal("expected non-DeepSeek scheduled task to receive web_search tool when chat had web search enabled")
	}
	if !sawLanguageRule.Load() {
		t.Fatal("expected strengthened language instruction in system prompt")
	}
	if searchCalls.Load() != 1 {
		t.Fatalf("expected 1 authenticated web_search API call, got %d", searchCalls.Load())
	}
	answer, err := store.answer(task.ID)
	if err != nil {
		t.Fatalf("read task answer: %v", err)
	}
	want := "I'll look up the current live conditions in Beijing.\n\n## Beijing Weather\nSunny, high 6°C, low -7°C."
	if answer != want {
		t.Fatalf("unexpected task answer formatting:\ngot:  %q\nwant: %q", answer, want)
	}
}
