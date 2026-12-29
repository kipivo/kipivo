package host

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"
)

// The test process only prepares an isolated queue and a loopback model.
// The released executable owns the whole turn, including Go ↔ Pi ↔ Rust.
func TestPackagedService(t *testing.T) {
	bundle := os.Getenv("TEST_BUNDLE")
	if bundle == "" {
		t.Skip("requires the extracted desktop application")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	r := Bundle(bundle)
	r.Profile = filepath.Join(root, ".kipivo", "desktop")
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		serviceModel(t, w, req, requests.Add(1))
	}))
	defer server.Close()
	profiles, err := r.config(ctx, ProviderInput{Type: "save", Name: "Local", Model: "sample", BaseURL: server.URL + "/v1", ContextWindow: 8192})
	if err != nil || len(profiles) != 1 {
		t.Fatalf("packaged worker could not create the isolated provider: %v", err)
	}
	folder := filepath.Join(root, "sample")
	if err := os.Mkdir(folder, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(folder, "demo.ts"), []byte("export function packagedGreeting() { return 42; }\n"), 0600); err != nil {
		t.Fatal(err)
	}
	dir, err := project(folder, r.Profile)
	if err != nil {
		t.Fatal(err)
	}
	emptyRepository(t, folder)
	list, err := r.gitRead(ctx, dir, "")
	if err != nil || string(list) != "?? demo.ts\x00" {
		t.Fatalf("packaged Git status failed: %v", err)
	}
	head, err := r.gitRead(ctx, dir, "demo.ts")
	if err != nil || string(head) != "worktree\x00" {
		t.Fatalf("packaged Git inspection failed: %v", err)
	}
	store, err := r.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	id := randomID()
	task := savedTask{Task: Task{ID: id, Status: "queued", RunAfterQuit: true}, projectRef: dir.reference(), Owner: "guest", Provider: profiles[0].ID, Goal: "Exercise packaged tools"}
	if err = store.edit(func(q *queue) (bool, error) { q.Items = []savedTask{task}; return true, nil }); err != nil {
		t.Fatal(err)
	}

	bin := hostBinary(bundle)
	cmd := command(ctx, root, serviceEnv(root), bin, ServiceFlag)
	if err := cmd.Run(); err != nil {
		t.Fatalf("packaged service failed: %v", err)
	}
	if err = store.edit(func(q *queue) (bool, error) {
		if len(q.Items) != 1 || q.Items[0].ID != id || q.Items[0].Status != "done" {
			return false, errTask
		}
		return false, nil
	}); err != nil {
		t.Fatalf("task not completed after %d model requests: %v", requests.Load(), err)
	}
	answer, err := loadPrivate(store.path(id+".txt"), 1024)
	if err != nil || string(answer) != "packaged reply" || requests.Load() != 5 {
		t.Fatal("unexpected packaged task result or replay")
	}
}

func serviceModel(t *testing.T, w http.ResponseWriter, r *http.Request, call int32) {
	t.Helper()
	var body struct {
		Tools    []struct{ Function struct{ Name string } }
		Messages []struct {
			Role    string
			Content json.RawMessage
		}
	}
	if r.URL.Path != "/v1/chat/completions" || r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body) != nil || len(body.Messages) == 0 {
		t.Error("unexpected model request")
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	var names []string
	for _, tool := range body.Tools {
		names = append(names, tool.Function.Name)
	}
	slices.Sort(names)
	if !slices.Equal(names, []string{
		"files",
		"find_definition",
		"find_references",
		"git_summary",
		"list_directory",
		"outline",
		"read_file",
		"search",
	}) {
		t.Error("background tool grants changed")
	}
	last := body.Messages[len(body.Messages)-1]
	steps := []struct{ name, args, want string }{
		{"read_file", `{"path":"demo.ts"}`, "packagedGreeting"},
		{"files", `{"query":"demo"}`, "demo.ts"},
		{"search", `{"query":"packagedGreeting"}`, "demo.ts"},
		{"git_summary", `{}`, "unborn"},
	}
	if int(call) > len(steps)+1 || (call > 1 && (last.Role != "tool" || !bytes.Contains(last.Content, []byte(steps[call-2].want)))) {
		t.Errorf("unexpected tool result on model request %d", call)
		http.Error(w, "unexpected result", http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	chunk := func(delta map[string]any, finish any) {
		_, _ = io.WriteString(w, "data: ")
		_ = json.NewEncoder(w).Encode(map[string]any{"id": "local", "object": "chat.completion.chunk", "model": "sample", "created": 1,
			"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}}})
		_, _ = io.WriteString(w, "\n")
	}
	chunk(map[string]any{"role": "assistant"}, nil)
	if int(call) <= len(steps) {
		step := steps[call-1]
		chunk(map[string]any{"tool_calls": []any{map[string]any{"index": 0, "id": "call_" + step.name, "type": "function", "function": map[string]string{"name": step.name, "arguments": step.args}}}}, nil)
		chunk(map[string]any{}, "tool_calls")
	} else {
		chunk(map[string]any{"content": "packaged reply"}, "stop")
	}
	_, _ = io.WriteString(w, "data: [DONE]\n\n")
}
