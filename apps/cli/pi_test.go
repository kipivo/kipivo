package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type piTestConfig struct{ endpoint, model, key string }

func modelConfig(t *testing.T) piTestConfig {
	t.Helper()
	required := func(name string) string {
		t.Helper()
		value := strings.TrimSpace(os.Getenv(name))
		if value == "" {
			t.Fatalf("Set %s in the root .env or shell", name)
		}
		return value
	}
	endpoint := required("MODEL_API_URL")
	u := parsePiEndpoint(endpoint)
	if u == nil {
		t.Fatal("MODEL_API_URL must use HTTPS or loopback HTTP without embedded credentials, query or fragment")
	}
	endpoint = strings.TrimRight(endpoint, "/")
	path := strings.TrimRight(u.EscapedPath(), "/")
	if path == "" {
		endpoint += "/v1"
	} else if strings.HasSuffix(path, "/chat/completions") {
		endpoint = strings.TrimSuffix(endpoint, "/chat/completions")
	}
	return piTestConfig{endpoint, required("MODEL_TYPE"), required("MODEL_API_KEY")}
}

func (cfg piTestConfig) reply(t *testing.T, prompt string, flags ...string) string {
	t.Helper()
	t.Setenv("KIPIVO_PI_API_KEY", cfg.key)
	ctx, cancel := context.WithTimeout(t.Context(), 75*time.Second)
	defer cancel()
	var out strings.Builder
	args := []string{"-endpoint", cfg.endpoint, "-model", cfg.model, "-web=false"}
	if runPi(ctx, append(args, flags...), strings.NewReader(prompt), &out, io.Discard) != 0 {
		t.Fatal("Pi failed. Check the worker, endpoint, model ID, API key and streaming support")
	}
	return strings.TrimSpace(out.String())
}

func (cfg piTestConfig) checkText(t *testing.T) {
	t.Helper()
	if cfg.reply(t, "Reply with exactly KIPIVO_OK") != "KIPIVO_OK" {
		t.Fatal("Pi completed but the streamed reply did not match the expected marker")
	}
}

func TestPiEndpoint(t *testing.T) {
	for _, tc := range []struct {
		name, endpoint string
		valid          bool
	}{
		{"https", "https://example.test/v1", true},
		{"loopback IPv6", "http://[::1]:11434/v1", true},
		{"remote HTTP", "http://example.test", false},
		{"credentials", "https://user@example.test", false},
		{"empty query", "https://example.test/v1?", false},
		{"fragment", "https://example.test/v1#foo", false},
		{"relative", "/v1", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if (parsePiEndpoint(tc.endpoint) != nil) != tc.valid {
				t.Fatal("unexpected endpoint validation result")
			}
		})
	}
}

func TestPiModelSmoke(t *testing.T) {
	t.Setenv("MODEL_TYPE", "test-model")
	t.Setenv("MODEL_API_KEY", "synthetic")
	t.Setenv("KIPIVO_PI_API_KEY", "unrelated")
	for _, tc := range []struct{ name, base, path string }{
		{"origin", "/", "/v1/chat/completions"},
		{"custom base", "/api/v1/", "/api/v1/chat/completions"},
		{"full route", "/chat/completions", "/chat/completions"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body struct {
					Model  string
					Stream bool
					Tools  []json.RawMessage
				}
				if r.URL.Path != tc.path || r.Header.Get("Authorization") != "Bearer synthetic" ||
					json.NewDecoder(r.Body).Decode(&body) != nil || body.Model != "test-model" || !body.Stream || len(body.Tools) != 0 {
					t.Error("unexpected Pi smoke request")
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"KIPIVO_\"}}]}\n\n")
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
			}))
			defer server.Close()
			t.Setenv("MODEL_API_URL", server.URL+tc.base)
			modelConfig(t).checkText(t)
		})
	}
}

func TestStandalonePi(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	skill := filepath.Join(dir, "SKILL.md")
	if err := os.WriteFile(skill, []byte("---\nname: demo\ndescription: test\n---\nTEST-MARKER"), 0600); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if !bytes.Contains(data, []byte("TEST-MARKER")) || r.Header.Get("Authorization") != "Bearer temporary" || r.URL.Path != "/v1/chat/completions" {
			t.Error("skill or API configuration missing")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer server.Close()
	t.Setenv("KIPIVO_PI_API_KEY", "temporary")
	var out, stderr bytes.Buffer
	if runPi(ctx, []string{"-model", "test", "-skill", skill, "-endpoint", server.URL + "/v1"}, strings.NewReader("hello"), &out, &stderr) != 0 || strings.TrimSpace(out.String()) != "done" {
		t.Fatal("standalone Pi failed", stderr.String())
	}
	if runPi(ctx, []string{"-model", "test", "-endpoint", "http://example.invalid"}, strings.NewReader("hello"), &out, &stderr) == 0 {
		t.Fatal("insecure remote accepted")
	}
	if runPi(ctx, []string{"-fixture"}, strings.NewReader("hello"), &out, &stderr) != 0 {
		t.Fatal("fixture failed")
	}
}

func TestCLIListsAndLoadsPiResources(t *testing.T) {
	home := t.TempDir()
	project := t.TempDir()
	root := filepath.Join(project, ".pi", "skills", "cli-task")
	if err := os.MkdirAll(filepath.Join(root, "references"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "SKILL.md"), []byte("---\nname: cli-task\ndescription: CLI check\n---\nRead references/usage.md"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "references", "usage.md"), []byte("private-marker"), 0600); err != nil {
		t.Fatal(err)
	}
	prompt := filepath.Join(home, "summary.md")
	if err := os.WriteFile(prompt, []byte("Focus on $1 and ${@:2}"), 0600); err != nil {
		t.Fatal(err)
	}
	var log bytes.Buffer
	t.Run("local discovery", func(t *testing.T) {
		t.Setenv("HOME", home)
		var out bytes.Buffer
		if runPi(t.Context(), []string{"--list-skills", "--project", project}, strings.NewReader(""), &out, &log) != 0 || !strings.Contains(out.String(), "cli-task") || strings.Contains(out.String(), "private-marker") || strings.Contains(out.String(), "translate") {
			t.Fatal("CLI discovery failed")
		}
		if runPi(t.Context(), []string{"--list-prompts"}, strings.NewReader(""), &out, &log) != 0 || !strings.Contains(out.String(), "translate") {
			t.Fatal("missing prompts")
		}
	})
	for _, tc := range []struct{ flag, path, want string }{
		{"--skill", root, "private-marker"},
		{"--prompt-template", prompt, "Focus on one and two"},
	} {
		t.Run(tc.flag, func(t *testing.T) {
			t.Setenv("KIPIVO_PI_API_KEY", "temporary")
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				data, _ := io.ReadAll(r.Body)
				if !bytes.Contains(data, []byte(tc.want)) || bytes.Contains(data, []byte("/skill:")) {
					t.Error("missing or unexpanded command")
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
			}))
			defer srv.Close()
			if code := runPi(t.Context(), []string{"-model", "test", "-endpoint", srv.URL + "/v1", tc.flag, tc.path}, strings.NewReader("one two"), io.Discard, &log); code != 0 {
				t.Fatal("CLI resource run failed", code)
			}
		})
	}
}

func TestCLIWebDefaultsAndOptOut(t *testing.T) {
	t.Setenv("KIPIVO_PI_API_KEY", "synthetic")
	for _, web := range []bool{true, false} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			data, _ := io.ReadAll(r.Body)
			if bytes.Contains(data, []byte(`"name":"web_search"`)) != web || bytes.Contains(data, []byte(`"name":"fetch_content"`)) != web {
				t.Error("wrong web tools")
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		}))
		args := []string{"-model", "test", "-endpoint", server.URL}
		if !web {
			args = append(args, "-web=false")
		}
		if code := runPi(t.Context(), args, strings.NewReader("example"), io.Discard, io.Discard); code != 0 {
			t.Error("CLI failed", code)
		}
		server.Close()
	}
}
