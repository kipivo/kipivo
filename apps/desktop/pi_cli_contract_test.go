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
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"kipivo/internal/host"
)

// Exercise the pinned Pi CLI in Bun itself, without the npm executable's Node
// shebang. Resolve the dev dependency before switching to the synthetic project.
func TestBunPi(t *testing.T) {
	pkg, err := filepath.Abs("../../node_modules/@earendil-works/pi-coding-agent")
	check(t, err)
	manifest, err := os.ReadFile(filepath.Join(pkg, "package.json"))
	check(t, err)
	var cmd struct{ Bin struct{ Pi string } }
	check(t, json.Unmarshal(manifest, &cmd))
	if !filepath.IsLocal(cmd.Bin.Pi) {
		t.Fatal("expected a Pi entry point in the pinned package")
	}
	dir := t.TempDir()
	check(t, os.Symlink(testBun(t), filepath.Join(dir, "bun")))
	check(t, os.Symlink(filepath.Join(pkg, cmd.Bin.Pi), filepath.Join(dir, "pi.js")))
	program := filepath.Join(dir, "test-pi")
	// Set PATH before Bun starts. exec keeps Pi in the process owned by Go.
	const launcher = `#!/bin/sh
export PATH="${0%/*}"
exec "$PATH/bun" --no-env-file --no-install "$PATH/pi.js" "$@"
`
	check(t, os.WriteFile(program, []byte(launcher), 0700))
	checkPiContract(t, program)
}

func TestInstalledPi(t *testing.T) {
	bin := os.Getenv("TEST_PI")
	if bin == "" {
		t.Skip("select an installed Pi with TEST_PI")
	}
	checkPiContract(t, bin)
}

// Both entry points use a disposable home, a local model and synthetic files.
func checkPiContract(t *testing.T, bin string) {
	t.Helper()
	r, dir := fixtureRuntime(t)
	r.Pi = bin
	home := t.TempDir()
	t.Setenv("HOME", home)
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"} {
		t.Setenv(key, "")
	}
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Tools []struct{ Function struct{ Name string } }
		}
		if r.URL.Path != "/v1/chat/completions" || json.NewDecoder(io.LimitReader(r.Body, 2<<20)).Decode(&request) != nil {
			t.Error("unexpected request")
			http.Error(w, "bad", 400)
			return
		}
		count := calls.Add(1)
		var tools []string
		for _, tool := range request.Tools {
			tools = append(tools, tool.Function.Name)
		}
		slices.Sort(tools)
		expected := []string{"find", "grep", "ls", "read"}
		if count > 1 {
			expected = []string{"find", "grep", "ls", "project_edit", "project_write", "read"}
		}
		if !slices.Equal(tools, expected) {
			t.Errorf("unexpected Pi tools %v", tools)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"id\":\"test\",\"model\":\"local-fixture\",\"object\":\"chat.completion.chunk\",\"created\":1,\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\"},\"finish_reason\":null}]}\n\n")
		if count == 2 || count == 3 {
			name, args := "project_write", `{"path":"pi-output.txt","content":"verified"}`
			if count == 3 {
				name, args = "project_edit", `{"path":"pi-output.txt","edits":[{"oldText":"verified","newText":"edited"}]}`
			}
			fmt.Fprintf(w, `data: {"id":"test","model":"local-fixture","object":"chat.completion.chunk","created":1,"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call-%d","type":"function","function":{"name":%q,"arguments":%q}}]},"finish_reason":null}]}`+"\n\n", count, name, args)
			io.WriteString(w, "data: {\"id\":\"test\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n")
		} else {
			io.WriteString(w, "data: {\"id\":\"test\",\"model\":\"local-fixture\",\"object\":\"chat.completion.chunk\",\"created\":1,\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Local completion\"},\"finish_reason\":\"stop\"}]}\n\n")
		}
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()
	folder := filepath.Join(home, ".pi", "agent")
	check(t, os.MkdirAll(folder, 0700))
	check(t, os.WriteFile(filepath.Join(folder, "settings.json"), []byte(`{"defaultProvider":"local-only","defaultModel":"local-fixture","retry":{"enabled":false}}`), 0600))
	config := fmt.Sprintf(`{"providers":{"local-only":{"baseUrl":%q,"api":"openai-completions","apiKey":"dummy","models":[{"id":"local-fixture"}]}}}`, srv.URL+"/v1")
	check(t, os.WriteFile(filepath.Join(folder, "models.json"), []byte(config), 0600))
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	h, s := testHost(t, r, dir, true)
	for _, write := range []bool{false, true} {
		var err error
		s, err = h.Grant(ctx, s.Revision, host.Grant{Kind: "write", Enabled: write})
		check(t, err)
		next, err := h.Send(ctx, host.TurnRequest{Revision: s.Revision, Question: "Synthetic message", Locale: "en"}, nil)
		check(t, err)
		last := next.Messages[len(next.Messages)-1]
		if last.Answer != "Local completion" || last.Error != "" {
			t.Fatalf("Pi result %s, request count %d", last.Error, calls.Load())
		}
		if write {
			data, err := os.ReadFile(filepath.Join(dir, "pi-output.txt"))
			check(t, err)
			if string(data) != "edited" || calls.Load() != 4 {
				t.Fatal("expected project_write followed by project_edit")
			}
		}
		s = next
	}
}
