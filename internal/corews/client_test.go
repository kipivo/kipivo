package corews

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"kipivo/internal/testcore"

	"github.com/coder/websocket"
)

func TestEndToEndServeSecurityAndRead(t *testing.T) {
	bin := testcore.Binary(t)
	dataDir := t.TempDir()
	launcher := NewLauncher(Config{
		Binary:  bin,
		DataDir: dataDir,
		Port:    0,
	})
	client := NewClient(launcher)
	defer func() {
		if err := client.Close(); err != nil {
			t.Errorf("close client: %v", err)
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	// 1. Hello over authenticated WebSocket.
	hello, err := client.Hello(ctx)
	if err != nil {
		t.Fatalf("hello failed: %v", err)
	}
	if hello.Protocol != 2 || hello.Version == "" {
		t.Fatalf("unexpected hello response: %+v", hello)
	}

	port, err := launcher.EnsureRunning(ctx)
	if err != nil {
		t.Fatalf("ensure running: %v", err)
	}

	// 2. Security: reject browser Origin header with 403.
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/health", port), nil)
	if err != nil {
		t.Fatalf("new health req: %v", err)
	}
	req.Header.Set("Origin", "http://evil.example")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("origin probe: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for Origin header, got %d", resp.StatusCode)
	}

	// 3. Security: reject missing or invalid Bearer token on /ws with 401.
	wsURL := fmt.Sprintf("ws://127.0.0.1:%d/ws", port)
	if _, wsResp, err := websocket.Dial(ctx, wsURL, nil); err == nil {
		t.Fatal("expected unauthenticated ws dial to fail")
	} else if wsResp == nil || wsResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got resp=%v err=%v", wsResp, err)
	}

	badHeaders := http.Header{"Authorization": []string{"Bearer invalid-token"}}
	if _, wsResp, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: badHeaders}); err == nil {
		t.Fatal("expected wrong-token ws dial to fail")
	} else if wsResp == nil || wsResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 with wrong token, got resp=%v err=%v", wsResp, err)
	}

	// 4. End-to-end read on a real temporary project directory.
	projectDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(projectDir, "hello.ts"), []byte("export const answer = 42;\n"), 0o600); err != nil {
		t.Fatalf("write fixture file: %v", err)
	}
	data, truncated, err := client.Read(ctx, projectDir, "files", `{"query":"hello","scope":"visible"}`)
	if err != nil {
		t.Fatalf("read files failed: %v", err)
	}
	if truncated {
		t.Fatal("expected non-truncated result")
	}
	if !strings.Contains(string(data), "hello.ts") {
		t.Fatalf("expected hello.ts in files response, got %s", string(data))
	}

	// 5. DiffUnified and DiffCount over WebSocket.
	unified, err := client.DiffUnified(ctx, "note.txt", "a\nb\nc\n", "a\nB\nc\n")
	if err != nil {
		t.Fatalf("diff.unified failed: %v", err)
	}
	wantDiff := "--- a/note.txt\n+++ b/note.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n"
	if unified != wantDiff {
		t.Fatalf("unexpected unified diff:\ngot:\n%s\nwant:\n%s", unified, wantDiff)
	}
	added, removed, err := client.DiffCount(ctx, []uint32{1, 2, 3, 4}, []uint32{2, 3, 4, 1})
	if err != nil {
		t.Fatalf("diff.count failed: %v", err)
	}
	if added != 1 || removed != 1 {
		t.Fatalf("unexpected diff.count: +%d -%d", added, removed)
	}

	// 6. Streaming agent turn over WebSocket (`turn.start` -> `turn.event`).
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hello \"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"from Rust!\"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":3,\"total_tokens\":8}}\n\n")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer llm.Close()

	var deltas strings.Builder
	result, err := client.RunTurn(ctx, fixtureTurn("run-ws-1", llm.URL), nil, func(ev TurnEvent) error {
		if ev.Kind == "text_delta" {
			deltas.WriteString(ev.Delta)
		}
		return nil
	})
	if err != nil || result != "Hello from Rust!" || deltas.String() != result {
		t.Fatalf("turn event stream did not match the completed reply: %v", err)
	}

	// 7. Safe project file read/write with SHA-256 optimistic lock and sensitive-path blocking.
	if _, err := client.WriteFile(ctx, projectDir, ".env", "SECRET=1", ""); err == nil {
		t.Fatal("expected .env write to be blocked by kipivo-security")
	}
	w1, err := client.WriteFile(ctx, projectDir, "notes/plan.md", "v1\n", "")
	if err != nil {
		t.Fatalf("fs.write failed: %v", err)
	}
	snap, err := client.ReadFile(ctx, projectDir, "notes/plan.md")
	if err != nil || snap.Text != "v1\n" || snap.SHA256 != w1.SHA256 {
		t.Fatalf("unexpected fs.read result: snap=%+v err=%v", snap, err)
	}
	if _, err := client.WriteFile(ctx, projectDir, "notes/plan.md", "v2\n", "stale-sha"); err == nil {
		t.Fatal("expected stale expected_sha256 to fail with conflict")
	}
	w2, err := client.WriteFile(ctx, projectDir, "notes/plan.md", "v2\n", snap.SHA256)
	if err != nil || w2.UndoID == "" || w1.UndoID == "" {
		t.Fatalf("fs.write did not return undo receipts: %v", err)
	}
	if _, err := client.UndoWrites(ctx, w1.UndoID); err == nil {
		t.Fatal("old undo overwrote a newer change")
	}
	for _, id := range []string{w2.UndoID, w1.UndoID} {
		if restored, err := client.UndoWrites(ctx, id); err != nil || restored != 1 {
			t.Fatalf("fs.undo did not preserve the retryable receipt: %v", err)
		}
	}
	if _, err := os.Stat(filepath.Join(projectDir, "notes", "plan.md")); !os.IsNotExist(err) {
		t.Fatal("undo of file creation did not remove the file")
	}

	// 8. Profile settings persistence round-trip (`settings.get` / `settings.set`).
	var settings map[string]any
	if err := client.GetSettings(ctx, &settings); err != nil {
		t.Fatalf("settings.get failed: %v", err)
	}
	if settings["locale"] != "system" {
		t.Fatalf("unexpected default settings: %+v", settings)
	}
	settings["locale"] = "zh-CN"
	settings["theme"] = "dark"
	var saved map[string]any
	if err := client.SetSettings(ctx, settings, &saved); err != nil {
		t.Fatalf("settings.set failed: %v", err)
	}
	if saved["locale"] != "zh-CN" || saved["theme"] != "dark" {
		t.Fatalf("unexpected saved settings: %+v", saved)
	}

	// 9. Durable task queue + live `tasks.changed` WS broadcast + revision lock + idempotency.
	taskEventCh := client.TaskChanges()
	t1, rev1, err := client.CreateTask(ctx, "Refactor core", "Run checks", projectDir, "req-idem-1")
	if err != nil || rev1 == 0 || t1.Status != "queued" {
		t.Fatalf("tasks.create failed: task=%+v rev=%d err=%v", t1, rev1, err)
	}
	select {
	case payload := <-taskEventCh:
		if payload.TaskID != t1.ID || payload.Revision != rev1 {
			t.Fatal("unexpected tasks.changed hint")
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for tasks.changed broadcast")
	}
	// Idempotent duplicate request_id returns the same task without advancing revision.
	dup, revDup, err := client.CreateTask(ctx, "Refactor core", "Run checks", projectDir, "req-idem-1")
	if err != nil || dup.ID != t1.ID || revDup != rev1 {
		t.Fatalf("idempotent create mismatch: dup=%+v rev=%d wantRev=%d err=%v", dup, revDup, rev1, err)
	}
	stale := uint64(999)
	if _, _, err := client.UpdateTask(ctx, t1.ID, "cancelled", &stale); err == nil {
		t.Fatal("expected stale expected_revision to fail")
	}
	if _, _, err := client.UpdateTask(ctx, t1.ID, "cancelled", &t1.Revision); err != nil {
		t.Fatalf("tasks.update cancel failed: %v", err)
	}
	cleared, _, err := client.ClearCompletedTasks(ctx)
	if err != nil || cleared != 1 {
		t.Fatalf("tasks.clear_completed failed: cleared=%d err=%v", cleared, err)
	}
	listAfter, err := client.ListTasks(ctx)
	if err != nil || len(listAfter.Tasks) != 0 {
		t.Fatalf("expected empty task list after clear, got %+v err=%v", listAfter, err)
	}

	// 10. Reverse Go Broker callback (`broker_call` -> `broker_reply`) + SQLite routines & FTS5 history.
	brokerCalls := 0
	broker := func(_ context.Context, tool string, _ json.RawMessage) (string, error) {
		brokerCalls++
		if tool == "web_search" {
			return "search-hit: kipivo-rust-core", nil
		}
		return "", fmt.Errorf("unexpected tool: %s", tool)
	}
	round := 0
	llmBroker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		round++
		if round == 1 {
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"tc_1\",\"function\":{\"name\":\"web_search\",\"arguments\":\"{\\\"query\\\":\\\"kipivo\\\"}\"}}]}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			return
		}
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"found kipivo-rust-core\"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer llmBroker.Close()

	request := fixtureTurn("run-broker-1", llmBroker.URL)
	request.BrokerTools = []ToolSpec{fixtureSearchSpec()}
	got, err := client.RunTurn(ctx, request, broker, nil)
	if err != nil || got != "found kipivo-rust-core" || brokerCalls != 1 {
		t.Fatalf("unexpected broker turn calls=%d err=%v", brokerCalls, err)
	}

	if _, err := client.HelloAsDesktop(ctx, "acct-1"); err != nil {
		t.Fatalf("HelloAsDesktop failed: %v", err)
	}
	if err := client.SetDesktopOwner(ctx, "acct-2"); err != nil {
		t.Fatalf("SetDesktopOwner failed: %v", err)
	}
	if err := client.WakeScheduler(ctx); err != nil {
		t.Fatalf("WakeScheduler failed: %v", err)
	}
	preview, err := client.PreviewRoutine(ctx, "daily 09:15", "Asia/Shanghai", "coalesce", 3)
	if err != nil || len(preview) != 3 {
		t.Fatalf("routines.preview failed: preview=%v err=%v", preview, err)
	}
	routine, err := client.CreateRoutine(ctx, "Daily check", "Inspect git", projectDir, "0 9 * * *", "UTC", "coalesce")
	if err != nil || routine.NextRunAt == 0 {
		t.Fatalf("routines.create failed: routine=%+v err=%v", routine, err)
	}
	routines, err := client.ListRoutines(ctx)
	if err != nil || len(routines) != 1 || routines[0].ID != routine.ID {
		t.Fatalf("routines.list mismatch: %+v err=%v", routines, err)
	}
	paused, err := client.PauseRoutine(ctx, routine.ID, false)
	if err != nil || paused.Enabled {
		t.Fatalf("routines.pause failed: %+v err=%v", paused, err)
	}
	resumed, err := client.ResumeRoutine(ctx, routine.ID)
	if err != nil || !resumed.Enabled || resumed.NextRunAt == 0 {
		t.Fatalf("routines.resume failed: %+v err=%v", resumed, err)
	}
	runTask, _, err := client.RunRoutine(ctx, routine.ID)
	if err != nil || runTask.RoutineID != routine.ID {
		t.Fatalf("routines.run failed: %+v err=%v", runTask, err)
	}
	runs, err := client.ListRoutineRuns(ctx, routine.ID, 12)
	if err != nil || len(runs) == 0 || runs[0].ID != runTask.ID {
		t.Fatalf("routines.runs failed: %+v err=%v", runs, err)
	}
	if _, _, _, err := client.CancelTask(ctx, runTask.ID, nil); err != nil {
		t.Fatalf("tasks.cancel failed: %v", err)
	}
	if err := client.ClearDesktopOwner(ctx); err != nil {
		t.Fatalf("ClearDesktopOwner failed: %v", err)
	}
	if deleted, err := client.DeleteRoutineWithOptions(ctx, routine.ID, true); err != nil || !deleted {
		t.Fatalf("routines.delete failed: deleted=%v err=%v", deleted, err)
	}

	if err := client.SaveChatMessage(ctx, "chat-sqlite-1", projectDir, "SQLite Check", "user", "FTS5 indexing works great"); err != nil {
		t.Fatalf("history.save failed: %v", err)
	}
	hits, err := client.SearchChats(ctx, "FTS5", 10)
	if err != nil || len(hits) != 1 || hits[0].ChatID != "chat-sqlite-1" {
		t.Fatalf("history.search mismatch: %+v err=%v", hits, err)
	}

	// 11. Reusing an already-running server on a known port via a second Launcher.
	second := NewClient(NewLauncher(Config{
		Binary:  bin,
		DataDir: dataDir,
		Port:    port,
	}))
	defer second.Close()
	hello2, err := second.Hello(ctx)
	if err != nil {
		t.Fatalf("second client hello failed: %v", err)
	}
	if hello2.Version != hello.Version {
		t.Fatalf("expected matching version %q, got %q", hello.Version, hello2.Version)
	}

	// 12. Discovering and reusing a standalone daemon (without --exit-on-stdin-eof) via serve.json.
	daemonDir := t.TempDir()
	daemonCmd := exec.CommandContext(ctx, bin, "serve", "--port", "0", "--data-dir", daemonDir, "--ready-stdout")
	daemonOut, err := daemonCmd.StdoutPipe()
	if err != nil {
		t.Fatalf("daemon stdout pipe: %v", err)
	}
	if err := daemonCmd.Start(); err != nil {
		t.Fatalf("start standalone daemon: %v", err)
	}
	defer func() {
		_ = daemonCmd.Process.Kill()
		_ = daemonCmd.Wait()
	}()
	var daemonReady readyLine
	if err := json.NewDecoder(daemonOut).Decode(&daemonReady); err != nil || !daemonReady.Ready || daemonReady.Port <= 0 {
		t.Fatalf("standalone daemon ready failed: %+v err=%v", daemonReady, err)
	}
	info, ok := Discover(daemonDir)
	if !ok || info.Port != daemonReady.Port || info.Protocol != expectedProtocol {
		t.Fatalf("Discover failed: ok=%v info=%+v wantPort=%d", ok, info, daemonReady.Port)
	}
	auto := NewClient(NewLauncher(Config{
		Binary:  bin,
		DataDir: daemonDir,
		Port:    0,
	}))
	defer auto.Close()
	if h, err := auto.Hello(ctx); err != nil || h.Version != hello.Version {
		t.Fatalf("auto-discovered client hello failed: %+v err=%v", h, err)
	}
	if err := auto.ShutdownServer(ctx); err != nil {
		t.Fatalf("ShutdownServer failed: %v", err)
	}
}

func fixtureTurn(id, url string) TurnRequest {
	return TurnRequest{
		RunID:     id,
		Providers: []ProviderConfig{{API: "open_ai_chat", BaseURL: url + "/v1", Model: "fixture"}},
		Messages:  []Message{TextMessage("user", "fixture")},
	}
}
