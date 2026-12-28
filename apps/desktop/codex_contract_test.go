package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo/internal/host"
)

// Optional check with the installed CLI's real JSON stream and on-disk resume.
// Only the model transport is replaced. This temporary home has no CLI login.
func TestInstalledCodex(t *testing.T) {
	bin := os.Getenv("TEST_CODEX")
	if bin == "" {
		t.Skip("select an installed Codex with TEST_CODEX")
	}
	if !filepath.IsAbs(bin) || strings.ContainsAny(bin, "'\r\n") {
		t.Fatal("expected an absolute CLI path")
	}
	r, dir := fixtureRuntime(t)
	home := t.TempDir()
	t.Setenv("HOME", home)
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"} {
		t.Setenv(key, "")
	}
	var calls atomic.Int32
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/v1/responses" || req.Method != "POST" {
			http.NotFound(w, req)
			return
		}
		body, err := io.ReadAll(io.LimitReader(req.Body, 4<<20))
		if err != nil || req.Header.Get("Authorization") != "" {
			t.Error("unexpected transport")
			w.WriteHeader(400)
			return
		}
		id := calls.Add(1)
		if id == 2 && (!strings.Contains(string(body), "First fixture") || !strings.Contains(string(body), "Second fixture")) {
			t.Error("missing CLI resume context")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		message := map[string]any{"type": "message", "id": "msg_1", "role": "assistant", "status": "completed", "content": []any{map[string]any{"type": "output_text", "text": "Local Codex reply", "annotations": []any{}}}}
		emit := func(kind string, payload map[string]any) {
			payload["type"] = kind
			bytes, _ := json.Marshal(payload)
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", kind, bytes)
		}
		responseID := fmt.Sprintf("resp_%d", id)
		emit("response.created", map[string]any{"response": map[string]any{"id": responseID, "status": "in_progress"}})
		emit("response.output_item.added", map[string]any{"output_index": 0, "item": map[string]any{"id": "msg_1", "role": "assistant", "type": "message", "status": "in_progress", "content": []any{}}})
		emit("response.output_text.delta", map[string]any{"output_index": 0, "item_id": "msg_1", "content_index": 0, "delta": "Local Codex reply"})
		emit("response.output_item.done", map[string]any{"output_index": 0, "item": message})
		emit("response.completed", map[string]any{"response": map[string]any{"id": responseID, "status": "completed", "output": []any{message}, "usage": map[string]any{"input_tokens": 12, "output_tokens": 5, "total_tokens": 17}}})
	}))
	defer site.Close()
	script := `#!/bin/sh
exec '` + bin + `' -c 'model="local-codex"' -c 'model_provider="fixture"' -c 'model_providers.fixture={name="Local Fixture",base_url="` + site.URL + `/v1",wire_api="responses",requires_openai_auth=false}' "$@"
`
	r.Codex = filepath.Join(home, "codex-fixture")
	check(t, os.WriteFile(r.Codex, []byte(script), 0700))
	h, s := testHost(t, r, dir, true)
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	for _, prompt := range []string{"First fixture", "Second fixture"} {
		next, err := h.Send(ctx, host.TurnRequest{Revision: s.Revision, Question: prompt, Locale: "en"}, nil)
		check(t, err)
		last := next.Messages[len(next.Messages)-1]
		if last.Error != "" || last.Answer != "Local Codex reply" {
			t.Fatalf("Codex response failed %q, local calls %d", last.Error, calls.Load())
		}
		s = next
	}
	if calls.Load() != 2 {
		t.Fatal("expected two local requests")
	}
}
