package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo/internal/host"
)

func testRuntime() (host.Runtime, error) {
	if bundle := os.Getenv("TEST_BUNDLE"); bundle != "" {
		return host.Bundle(bundle), nil
	}
	return host.Discover()
}

func fixtureRuntime(t *testing.T) (host.Runtime, string) {
	t.Helper()
	r, err := testRuntime()
	check(t, err)
	if _, err := os.Stat(r.Core); err != nil {
		t.Fatal("run bun run cli desktop runtime before the desktop integration tests")
	}
	r.External, r.Codex, r.Pi = "", "", ""
	root := t.TempDir()
	r.Profile = filepath.Join(root, ".kipivo", "test")
	dir := filepath.Join(root, "sample-project")
	check(t, os.Mkdir(dir, 0700))
	check(t, os.WriteFile(filepath.Join(dir, "sample.txt"), []byte("original fixture"), 0600))
	return r, dir
}

func testHost(t *testing.T, r host.Runtime, dir string, confirm bool) (*host.Host, host.State) {
	t.Helper()
	h := host.New(r, host.Dialogs{
		Pick:    func(context.Context, bool, string) (string, error) { return dir, nil },
		Confirm: func(context.Context, string, string, string, string) bool { return confirm },
	})
	t.Cleanup(h.Close)
	return h, openLocalProject(t, t.Context(), h)
}

// A new profile makes an explicit choice. Additional windows reuse that
// profile instead of creating another local identity.
func openLocalProject(t *testing.T, ctx context.Context, h *host.Host) host.State {
	t.Helper()
	s, err := h.Open(ctx)
	check(t, err)
	if s.Account.Status == "setup" {
		s, err = h.Account(ctx, s.Revision, "local", "en")
		check(t, err)
	}
	if s.Account.Status != "local" {
		t.Fatalf("expected local workspace, got %s", s.Account.Status)
	}
	s, err = h.Choose(ctx, s.Revision, "en")
	check(t, err)
	return s
}

func fixtureProfile(url string) host.ProviderInput {
	return host.ProviderInput{Type: "save", Name: "Local fixture", Model: "sample", BaseURL: url + "/v1", ContextWindow: 8192}
}

func TestPiWorker(t *testing.T) { checkPiWorker(t) }

func checkPiWorker(t *testing.T) {
	for _, mode := range []string{"readOnly", "workspaceWrite"} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			r, dir := fixtureRuntime(t)
			server := fakeProvider(t, mode)
			defer server.Close()
			h, s := testHost(t, r, dir, true)
			s, err := h.Provider(ctx, s.Revision, fixtureProfile(server.URL))
			check(t, err)
			if mode == "workspaceWrite" {
				s, err = h.Grant(ctx, s.Revision, host.Grant{Kind: "write", Enabled: true})
				check(t, err)
				if !s.AllowWrite {
					t.Fatal("grant missing")
				}
			}
			source := s.Active.Source
			var previous string
			for i := 1; i <= 3; i++ {
				pieces, steps, changes := 0, 0, 0
				rev := s.Revision
				var runID string
				s, err = h.Send(ctx, host.TurnRequest{Revision: rev, Question: "test turn", Locale: "en"}, func(e host.TurnEvent) error {
					if e.Type == "started" {
						runID = e.RunID
					}
					if runID == "" || runID == previous || runID != e.RunID {
						t.Error("expected a fresh ID shared by all events in the turn")
					}
					if e.Type == "delta" {
						pieces++
						if i == 2 && pieces == 1 {
							if h.Stop(previous) || !h.Stop(runID) {
								t.Error("stop matched the wrong request")
							}
							if _, err := h.Chat(rev, host.ChatRequest{Action: "new"}); err == nil {
								t.Error("overlap allowed")
							}
						}
					}
					if e.Type == "step" && e.Status == "succeeded" {
						steps++
					}
					if e.Type == "change" {
						changes++
						if s.Diff && (!e.Counted || e.Added != 1 || (e.Text == "sample.txt" && e.Removed != 1)) {
							t.Error("invalid native change summary")
						}
					}
					return nil
				})
				check(t, err)
				previous = runID
				ans := s.Messages[i-1]
				if i == 2 {
					if ans.Error != "STOPPED" {
						t.Fatal("cancellation not acknowledged")
					}
				} else if ans.Error != "" || ans.Answer != "sample complete" || pieces < 2 {
					t.Fatalf("turn %d has no streamed answer (%s)", i, ans.Error)
				}
				if i == 1 {
					if s.AllowWrite && (changes != 2 || s.LastWrite == nil || len(s.LastWrite.Files) != 2) {
						t.Fatalf("expected two changes in one undo batch, got %d changes and batch %v", changes, s.LastWrite != nil)
					}
					if s.AllowWrite && steps != 5 {
						t.Fatalf("missing write tool steps: got %d", steps)
					}
					if !s.AllowWrite && (steps != 3 || changes != 0) {
						t.Fatalf("unexpected read-only tool set: steps=%d changes=%d", steps, changes)
					}
				}
			}
			data, err := os.ReadFile(filepath.Join(dir, "sample.txt"))
			check(t, err)
			added, addErr := os.ReadFile(filepath.Join(dir, "created.txt"))
			if mode == "workspaceWrite" {
				if string(data) != "edited fixture" || addErr != nil || string(added) != "new fixture" {
					t.Fatal("workspace edits missing")
				}
				s, err = h.UndoWrites(ctx, s.Revision, s.LastWrite.ID)
				check(t, err)
				original, err := os.ReadFile(filepath.Join(dir, "sample.txt"))
				check(t, err)
				if _, err := os.Stat(filepath.Join(dir, "created.txt")); !os.IsNotExist(err) || string(original) != "original fixture" || !s.LastWrite.Undone {
					t.Fatal("one undo must restore both the modified and the newly created file")
				}
			} else if string(data) != "original fixture" || !os.IsNotExist(addErr) {
				t.Fatal("read-only project modified")
			}
			active := s.Active.ID
			s, err = h.Chat(s.Revision, host.ChatRequest{Action: "new"})
			check(t, err)
			if s.AllowWrite || len(s.Messages) != 0 || s.Active.Source != source {
				t.Fatal("unexpected state for a new chat")
			}
			s, err = h.Chat(s.Revision, host.ChatRequest{Action: "open", ID: active})
			check(t, err)
			if s.AllowWrite || len(s.Messages) != 3 {
				t.Fatal("reopening a chat restored its grant or lost history")
			}
		})
	}
}
func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// Keep the read-only grant expectation independent of the live tool registry.
func readOnlyToolNames() []string {
	return []string{"files", "find_definition", "find_references", "git_summary", "list_directory", "outline", "read_file", "search"}
}

// Use the real Rust agent loop. Only the OpenAI-compatible endpoint is simulated.
func fakeProvider(t *testing.T, mode string) *httptest.Server {
	var calls atomic.Int32
	var pageURL string
	if mode == "browser" {
		page := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = io.WriteString(w, "<!doctype html><html><body><h1>Local page for Pi</h1></body></html>")
		}))
		t.Cleanup(page.Close)
		pageURL = page.URL
	}
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Tools    []struct{ Function struct{ Name string } }
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
		}
		if r.Method != "POST" || r.URL.Path != "/v1/chat/completions" ||
			json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body) != nil || len(body.Messages) == 0 {
			t.Error("unexpected model request")
			http.Error(w, "invalid", http.StatusBadRequest)
			return
		}
		var names []string
		for _, tool := range body.Tools {
			names = append(names, tool.Function.Name)
		}
		slices.Sort(names)
		expected := readOnlyToolNames()
		if mode != "worktree" && mode != "background" {
			expected = append(expected, "propose_task", "lookup_command", "memory", "skill", "subagent")
			if runtime.GOOS == "darwin" {
				expected = append(expected, "run_command")
			}
		}
		if mode == "workspaceWrite" || mode == "worktree" {
			expected = append(expected, "edit", "write_file")
		}
		if mode == "browser" {
			expected = append(expected, "browser")
		}
		slices.Sort(expected)
		if !slices.Equal(names, expected) {
			t.Errorf("unexpected tools on request %d: %q (expected %q)", calls.Load()+1, names, expected)
		}

		w.Header().Set("Content-Type", "text/event-stream")
		chunk := func(delta map[string]any, finish any) {
			_, _ = io.WriteString(w, "data: ")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": "fixture", "model": "sample", "object": "chat.completion.chunk", "created": 1,
				"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
			})
			_, _ = io.WriteString(w, "\n")
		}
		chunk(map[string]any{"role": "assistant"}, nil)
		call := calls.Add(1)
		latest := body.Messages[len(body.Messages)-1]
		firstReply := int32(4)
		if mode == "workspaceWrite" || mode == "worktree" {
			firstReply = 6
		}
		if mode == "browser" {
			firstReply = 2
			if call == firstReply && (!bytes.Contains(latest.Content, []byte("Local page for Pi")) || !bytes.Contains(latest.Content, []byte("Untrusted web page content"))) {
				t.Error("browser snapshot did not reach the model")
			}
		}
		if call > 1 && call <= firstReply && latest.Role != "tool" {
			t.Error("missing tool result")
		}
		if call == 4 && !bytes.Contains(latest.Content, []byte("sample.txt")) {
			t.Error("verified project search result missing")
		}
		switch {
		case call < firstReply:
			name, args := "read_file", map[string]string{"path": "sample.txt"}
			switch call {
			case 2:
				if !bytes.Contains(latest.Content, []byte("original fixture")) {
					t.Error("read did not reach the model")
				}
				name, args = "files", map[string]string{"query": "sample"}
			case 3:
				name, args = "search", map[string]string{"query": "original fixture"}
			case 4:
				name, args = "write_file", map[string]string{"path": "sample.txt", "text": "edited fixture"}
			case 5:
				name, args = "write_file", map[string]string{"path": "created.txt", "text": "new fixture"}
			}
			if mode == "browser" {
				name, args = "browser", map[string]string{"action": "open", "url": pageURL}
			}
			argsJSON, _ := json.Marshal(args)
			chunk(map[string]any{"tool_calls": []any{map[string]any{
				"index": 0, "id": "call_" + name, "type": "function",
				"function": map[string]any{"name": name, "arguments": string(argsJSON)},
			}}}, nil)
			chunk(map[string]any{}, "tool_calls")
		case call == firstReply+1:
			chunk(map[string]any{"content": "interrupted fixture"}, nil)
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
			case <-time.After(5 * time.Second):
				t.Error("worker did not cancel the model request")
			}
			return
		case call == firstReply, call == firstReply+2:
			if call == firstReply+2 {
				seen := false
				for _, msg := range body.Messages {
					if msg.Role != "assistant" {
						continue
					}
					seen = seen || strings.Contains(string(msg.Content), "sample complete")
					if strings.Contains(string(msg.Content), "interrupted fixture") {
						t.Error("cancelled content reentered history")
					}
				}
				if !seen {
					t.Error("completed turn missing after abort")
				}
			}
			chunk(map[string]any{"content": "sample "}, nil)
			chunk(map[string]any{"content": "complete"}, nil)
			chunk(map[string]any{}, "stop")
		default:
			t.Error("unexpected extra model request")
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	}))
}
