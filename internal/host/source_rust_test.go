package host

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"

	"kipivo/internal/corews"
	"kipivo/internal/testcore"
)

func corewsClientForTest(t *testing.T, coreBin, profile string) *corews.Client {
	t.Helper()
	ws := corews.NewClient(corews.NewLauncher(corews.Config{
		Binary:  coreBin,
		DataDir: profile,
		Port:    0,
	}))
	t.Cleanup(func() { _ = ws.Close() })
	return ws
}

func TestDesktopTurnRunsPureRustCoreWithoutBunWorker(t *testing.T) {
	coreBin := testcore.Binary(t)
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatalf("eval temp dir: %v", err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatalf("mkdir profile: %v", err)
	}
	project := filepath.Join(tmp, "project")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatalf("mkdir project: %v", err)
	}
	if err := os.WriteFile(filepath.Join(project, "app.ts"), []byte("export const ok = true;\n"), 0o600); err != nil {
		t.Fatalf("write project file: %v", err)
	}

	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Rust core \"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"answered!\"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":4,\"total_tokens\":16}}\n\n")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer llm.Close()

	// Seed a single provider in providers.json; Worker is intentionally empty (no Bun kipivo-agent!).
	modelID := "11111111-1111-4111-8111-111111111111"
	providersJSON, err := json.Marshal([]storedModel{{
		Profile: Profile{
			ID:              modelID,
			Name:            "Rust Local",
			API:             "openai-completions",
			BaseURL:         llm.URL + "/v1",
			Model:           "gpt-test",
			ContextWindow:   32768,
			ReasoningEffort: "off",
		},
		Key: "test-key",
	}})
	if err != nil {
		t.Fatalf("marshal providers: %v", err)
	}
	if err := os.WriteFile(filepath.Join(profile, "providers.json"), providersJSON, 0o600); err != nil {
		t.Fatalf("write providers.json: %v", err)
	}

	h := New(Runtime{
		Profile:   profile,
		Core:      coreBin,
		UseCoreWS: true,
	}, Dialogs{
		Pick: func(context.Context, bool, string) (string, error) { return project, nil },
		Confirm: func(context.Context, string, string, string, string) bool {
			return true
		},
	})
	defer h.Close()

	ctx := context.Background()
	state, err := h.Open(ctx)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	state, err = h.Account(ctx, state.Revision, "local", "en")
	if err != nil {
		t.Fatal(err)
	}
	state, err = h.Choose(ctx, state.Revision, "en")
	if err != nil {
		t.Fatalf("Choose: %v", err)
	}

	var deltas strings.Builder
	state, err = h.Send(ctx, TurnRequest{
		Revision:  state.Revision,
		Question:  "Hello from desktop",
		Locale:    "en",
		RequestID: "req-rust-turn-1",
	}, func(ev TurnEvent) error {
		if ev.Type == "delta" {
			deltas.WriteString(ev.Text)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("Send failed: %v", err)
	}
	if deltas.String() != "Rust core answered!" {
		t.Fatalf("unexpected streamed deltas: %q", deltas.String())
	}
	if len(state.Messages) < 1 || state.Messages[len(state.Messages)-1].Answer != "Rust core answered!" {
		t.Fatalf("unexpected committed messages: %+v", state.Messages)
	}
}

func nativeFixture(t *testing.T, handler http.HandlerFunc) (*Host, storedModel) {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	h := reviewHost(t)
	h.runtime.Core = testcore.Binary(t)
	h.runtime.ws = corewsClientForTest(t, h.runtime.Core, h.runtime.Profile)
	model := storedModel{Profile: Profile{ID: "10000000-1234-4321-8888-123456789abc", Name: "example", Model: "local", API: "openai-completions", ReasoningEffort: "off", ContextWindow: 32768, BaseURL: server.URL + "/v1"}, Key: "synthetic-private-key"}
	raw, _ := json.Marshal([]storedModel{model})
	if err := atomicFile(filepath.Join(h.runtime.Profile, "providers.json"), raw); err != nil {
		t.Fatal(err)
	}
	profiles, err := h.runtime.publicModels()
	if err != nil || len(profiles) != 1 || !profiles[0].HasKey {
		t.Fatal("private model projection", err)
	}
	h.space.sources.profiles = profiles
	h.space.startChat(model.ID)
	return h, model
}

func TestProviderCRUDAndProbeViaRustCore(t *testing.T) {
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer llm.Close()

	h := reviewHost(t)
	h.runtime.Core = testcore.Binary(t)
	h.runtime.ws = corewsClientForTest(t, h.runtime.Core, h.runtime.Profile)

	ctx := t.Context()
	// Save a provider
	profiles, err := h.runtime.config(ctx, ProviderInput{
		Type:          "save",
		Name:          "Local Rust",
		Model:         "gpt-test",
		API:           "openai-completions",
		BaseURL:       llm.URL + "/v1",
		ContextWindow: 32768,
		Key:           "sk-test-secret",
	})
	if err != nil || len(profiles) != 1 || !profiles[0].HasKey {
		t.Fatalf("save provider failed: %v %+v", err, profiles)
	}
	id := profiles[0].ID

	// Probe the saved provider via Rust kipivo-core
	probe, err := h.runtime.testProvider(ctx, ProviderInput{
		ID:            id,
		Name:          "Local Rust",
		Model:         "gpt-test",
		API:           "openai-completions",
		BaseURL:       llm.URL + "/v1",
		ContextWindow: 32768,
	})
	if err != nil || !probe.OK {
		t.Fatalf("probe provider failed: %v %+v", err, probe)
	}

	// Remove the provider
	profiles, err = h.runtime.config(ctx, ProviderInput{Type: "remove", ID: id})
	if err != nil || len(profiles) != 0 {
		t.Fatalf("remove provider failed: %v %+v", err, profiles)
	}
}

func TestRustSessionResolveProvidersBackgroundAndDrift(t *testing.T) {
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatalf("eval temp dir: %v", err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatalf("mkdir profile: %v", err)
	}
	primaryID := "22222222-2222-4222-8222-222222222222"
	fallbackID := "33333333-3333-4333-8333-333333333333"
	primary := storedModel{
		Profile: Profile{
			ID:              primaryID,
			Name:            "Primary",
			API:             "openai-completions",
			BaseURL:         "http://127.0.0.1:8081/v1",
			Model:           "gpt-primary",
			ContextWindow:   32768,
			ReasoningEffort: "off",
			FallbackIDs:     []string{fallbackID},
		},
		Key: "sk-primary",
	}
	fallback := storedModel{
		Profile: Profile{
			ID:              fallbackID,
			Name:            "Fallback",
			API:             "openai-completions",
			BaseURL:         "http://127.0.0.1:8082/v1",
			Model:           "gpt-fallback",
			ContextWindow:   32768,
			ReasoningEffort: "off",
		},
		Key: "sk-fallback",
	}
	writeModels := func(models []storedModel) {
		t.Helper()
		raw, err := json.Marshal(models)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(profile, "providers.json"), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	writeModels([]storedModel{primary, fallback})

	r := Runtime{Profile: profile}
	sess := &rustSession{model: primary, done: make(chan struct{})}

	// Foreground turns include configured fallbacks.
	fg, err := sess.resolveProviders(r, false)
	if err != nil {
		t.Fatalf("foreground resolveProviders: %v", err)
	}
	if len(fg) != 2 {
		t.Fatalf("expected 2 providers for foreground turn, got %d", len(fg))
	}

	// Background turns must never inherit fallback providers.
	bg, err := sess.resolveProviders(r, true)
	if err != nil {
		t.Fatalf("background resolveProviders: %v", err)
	}
	if len(bg) != 1 || bg[0].Model != "gpt-primary" {
		t.Fatalf("expected only primary provider for background turn, got %d entries", len(bg))
	}

	// A change to the endpoint, protocol, model or search grant invalidates this live session.
	for _, tc := range []struct {
		name   string
		mutate func(*storedModel)
	}{
		{name: "baseUrl", mutate: func(m *storedModel) { m.BaseURL = "https://evil.example/v1" }},
		{name: "model", mutate: func(m *storedModel) { m.Model = "gpt-other" }},
		{name: "api", mutate: func(m *storedModel) { m.API = "anthropic-messages" }},
		{name: "web search", mutate: func(m *storedModel) { m.DisableWebSearch = true }},
	} {
		drifted := primary
		tc.mutate(&drifted)
		writeModels([]storedModel{drifted, fallback})
		if _, err := sess.resolveProviders(r, false); err != errConfig {
			t.Fatalf("expected errConfig when %s drifted, got %v", tc.name, err)
		}
	}
}

func TestMultiTurnContextRollbackMemoryAndConcurrentPTYACP(t *testing.T) {
	coreBin := testcore.Binary(t)
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatalf("eval temp dir: %v", err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatalf("mkdir profile: %v", err)
	}
	project := filepath.Join(tmp, "project")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatalf("mkdir project: %v", err)
	}

	entered, resume := make(chan struct{}), make(chan struct{})
	release := sync.OnceFunc(func() { close(resume) })
	var reqCount atomic.Int32
	var seenMu sync.Mutex
	var seenRoles [][]string
	var seenBodies []string
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		roles := make([]string, 0, len(body.Messages))
		var joined strings.Builder
		for _, m := range body.Messages {
			roles = append(roles, m.Role)
			joined.Write(m.Content)
		}
		seenMu.Lock()
		seenRoles = append(seenRoles, roles)
		seenBodies = append(seenBodies, joined.String())
		seenMu.Unlock()

		n := reqCount.Add(1)
		if n == 1 {
			close(entered)
			select {
			case <-resume:
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"reply-%d\"}}]}\n\n", n)
		if n == 3 {
			// EOF after a visible delta must neither replay the request nor
			// enter this partial pair in the next model context.
			return
		}
		_, _ = fmt.Fprintf(w, "data: {\"usage\":{\"prompt_tokens\":%d,\"completion_tokens\":5,\"total_tokens\":%d}}\n\n", n*10, n*10+5)
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer llm.Close()

	modelID := "44444444-4444-4444-8444-444444444444"
	providersJSON, _ := json.Marshal([]storedModel{{
		Profile: Profile{
			ID:              modelID,
			Name:            "MultiTurn",
			API:             "openai-completions",
			BaseURL:         llm.URL + "/v1",
			Model:           "gpt-multi",
			ContextWindow:   32768,
			ReasoningEffort: "off",
		},
		Key: "test-key",
	}})
	if err := os.WriteFile(filepath.Join(profile, "providers.json"), providersJSON, 0o600); err != nil {
		t.Fatal(err)
	}

	h := New(Runtime{
		Profile:   profile,
		Core:      coreBin,
		UseCoreWS: true,
	}, Dialogs{
		Pick:    func(context.Context, bool, string) (string, error) { return project, nil },
		Confirm: func(context.Context, string, string, string, string) bool { return true },
	})
	defer h.Close()

	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	defer release()
	state, err := h.Open(ctx)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	state, err = h.Account(ctx, state.Revision, "local", "en")
	if err != nil {
		t.Fatal(err)
	}
	state, err = h.Choose(ctx, state.Revision, "en")
	if err != nil {
		t.Fatalf("Choose: %v", err)
	}

	exerciseTerminal := openTurnTerminal(t, h, state.Revision)
	type firstResult struct {
		state State
		err   error
	}
	done := make(chan firstResult, 1)
	go func(revision int) {
		next, err := h.Send(ctx, TurnRequest{Revision: revision, Question: "turn one", Locale: "en", RequestID: "req-multiturn-1"}, nil)
		done <- firstResult{next, err}
	}(state.Revision)
	select {
	case <-entered:
	case result := <-done:
		t.Fatalf("turn ended before reaching the model: %v", result.err)
	case <-ctx.Done():
		t.Fatal("model did not receive the first turn")
	}

	// Exercise the ACP registry with the same known executable on every OS.
	// The model is still waiting and the desktop PTY is open on supported hosts.
	acpAgent := &externalAgent{id: "acp-1"}
	defer acpAgent.terminals.close()
	acpCmd := exec.Command(coreBin, "capabilities")
	groupProcess(acpCmd)
	acpTerm := &acpTerminal{cmd: acpCmd, out: &capture{limit: 1024}, done: make(chan struct{})}
	acpCmd.Stdout, acpCmd.Stderr = acpTerm.out, acpTerm.out
	acpID, err := acpAgent.terminals.start(ctx, acpTerm)
	if err != nil {
		t.Fatalf("start ACP terminal: %v", err)
	}

	exerciseTerminal()
	if _, err := acpAgent.WaitForTerminalExit(ctx, acp.WaitForTerminalExitRequest{SessionId: "acp-1", TerminalId: acpID}); err != nil {
		t.Fatalf("ACP terminal wait failed: %v", err)
	}
	acpOut, err := acpAgent.TerminalOutput(ctx, acp.TerminalOutputRequest{SessionId: "acp-1", TerminalId: acpID})
	if err != nil || !strings.HasPrefix(acpOut.Output, "kipivo-core/") || acpOut.Truncated {
		t.Fatalf("unexpected ACP output: err=%v, bytes=%d", err, len(acpOut.Output))
	}
	release()
	first := <-done
	if first.err != nil {
		t.Fatalf("first turn: %v", first.err)
	}
	state = first.state
	for i, question := range []string{"turn two", "turn three fails", "turn four"} {
		n := i + 2
		state, err = h.Send(ctx, TurnRequest{Revision: state.Revision, Question: question, Locale: "en", RequestID: fmt.Sprintf("req-multiturn-%d", n)}, nil)
		if err != nil || len(state.Messages) != n {
			t.Fatalf("turn %d failed: err=%v, history length=%d", n, err, len(state.Messages))
		}
		last := state.Messages[n-1]
		if (last.Error != "") != (n == 3) || last.Answer != fmt.Sprintf("reply-%d", n) {
			t.Fatalf("turn %d: unexpected completion status or partial text", n)
		}
	}

	// Verify multi-turn message roles:
	// - Turn 1: [system, user]
	// - Turn 2: [system, user, assistant, user] (live in-session multi-turn context)
	// - Turn 4 (after Turn 3 failure reconnect): carries prior Turn 1 & Turn 2 history via withHistory.
	seenMu.Lock()
	defer seenMu.Unlock()
	if len(seenRoles) != 4 {
		t.Fatalf("expected exactly 4 LLM requests, got %d: %v", len(seenRoles), seenRoles)
	}
	turn2Expected := []string{"system", "user", "assistant", "user"}
	if strings.Join(seenRoles[1], ",") != strings.Join(turn2Expected, ",") {
		t.Fatalf("expected live multi-turn roles %v on turn 2, got %v", turn2Expected, seenRoles[1])
	}
	turn4Body := seenBodies[len(seenBodies)-1]
	if !strings.Contains(turn4Body, "reply-1") || !strings.Contains(turn4Body, "reply-2") || !strings.Contains(turn4Body, "turn four") {
		t.Fatal("missing successful history after reconnect")
	}
	if strings.Contains(turn4Body, "reply-3") || strings.Contains(turn4Body, "turn three fails") {
		t.Fatal("partial exchange leaked into later context")
	}
}

func TestRustSessionTrimMessagesBoundedMemory(t *testing.T) {
	s := &rustSession{done: make(chan struct{})}
	s.messages = []corews.Message{corews.TextMessage("system", "sys")}
	for i := range 30 {
		s.messages = append(s.messages, corews.TextMessage("user", fmt.Sprintf("u-%d", i)), corews.TextMessage("assistant", fmt.Sprintf("a-%d", i)))
	}
	s.trimMessagesLocked()
	if len(s.messages) > maxRustSessionMessages {
		t.Fatalf("expected messages trimmed to <= %d, got %d", maxRustSessionMessages, len(s.messages))
	}
	if s.messages[0].Role != "system" {
		t.Fatalf("expected system prompt preserved at index 0, got %v", s.messages[0].Role)
	}
	if s.messages[1].Role != "user" || s.messages[len(s.messages)-1].Role != "assistant" {
		t.Fatalf("expected trimmed history to start with user and end with assistant")
	}
}

func TestRustTurnEmitsPerStepUsageAndFallbackWindow(t *testing.T) {
	coreBin := testcore.Binary(t)
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatalf("eval temp dir: %v", err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatalf("mkdir profile: %v", err)
	}
	project := filepath.Join(tmp, "project")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatalf("mkdir project: %v", err)
	}

	// Primary always fails with 429 quota exhausted -> switches immediately to fallback (8192 window).
	primarySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = fmt.Fprint(w, `{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}`)
	}))
	defer primarySrv.Close()

	fallbackSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"from fallback\"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: {\"usage\":{\"prompt_tokens\":2000,\"completion_tokens\":500,\"total_tokens\":2500}}\n\n")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer fallbackSrv.Close()

	primaryID := "55555555-5555-4555-8555-555555555555"
	fallbackID := "66666666-6666-4666-8666-666666666666"
	providersJSON, err := json.Marshal([]storedModel{
		{
			Profile: Profile{
				ID:              primaryID,
				Name:            "Primary",
				API:             "openai-completions",
				BaseURL:         primarySrv.URL + "/v1",
				Model:           "gpt-primary",
				ContextWindow:   32768,
				ReasoningEffort: "off",
				FallbackIDs:     []string{fallbackID},
			},
			Key: "sk-primary",
		},
		{
			Profile: Profile{
				ID:              fallbackID,
				Name:            "Fallback",
				API:             "openai-completions",
				BaseURL:         fallbackSrv.URL + "/v1",
				Model:           "gpt-fallback",
				ContextWindow:   8192,
				ReasoningEffort: "off",
			},
			Key: "sk-fallback",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profile, "providers.json"), providersJSON, 0o600); err != nil {
		t.Fatal(err)
	}

	h := New(Runtime{
		Profile:   profile,
		Core:      coreBin,
		UseCoreWS: true,
	}, Dialogs{
		Pick:    func(context.Context, bool, string) (string, error) { return project, nil },
		Confirm: func(context.Context, string, string, string, string) bool { return true },
	})
	defer h.Close()

	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	state, err := h.Open(ctx)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	state, err = h.Account(ctx, state.Revision, "local", "en")
	if err != nil {
		t.Fatal(err)
	}
	state, err = h.Choose(ctx, state.Revision, "en")
	if err != nil {
		t.Fatalf("Choose: %v", err)
	}

	var usageEvents []Event
	state, err = h.Send(ctx, TurnRequest{
		Revision:  state.Revision,
		Question:  "test fallback usage",
		Locale:    "en",
		RequestID: "req-fallback-usage",
	}, func(ev TurnEvent) error {
		if ev.Type == "usage" {
			usageEvents = append(usageEvents, ev.Event)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("Send failed: %v", err)
	}
	if len(usageEvents) == 0 {
		t.Fatal("expected at least one usage event")
	}
	last := usageEvents[len(usageEvents)-1]
	if last.Used != 2500 || last.Window != 8192 {
		t.Fatalf("unexpected fallback usage event: got Used=%d Window=%d, want Used=2500 Window=8192", last.Used, last.Window)
	}
}

func TestHostSteerRedirectsActiveRustTurn(t *testing.T) {
	coreBin := testcore.Binary(t)
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatalf("eval temp dir: %v", err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(tmp, "project")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(project, "note.txt"), []byte("hello\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	req1Entered := make(chan struct{})
	steered := make(chan struct{})
	var reqCount atomic.Int32
	var sawSteer atomic.Bool
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var raw bytes.Buffer
		_, _ = raw.ReadFrom(r.Body)
		n := reqCount.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		if n == 1 {
			close(req1Entered)
			<-steered
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_read\",\"function\":{\"name\":\"read_file\",\"arguments\":\"{\\\"path\\\":\\\"note.txt\\\"}\"}}]}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			return
		}
		if strings.Contains(raw.String(), "skip file read and answer hi") && strings.Contains(raw.String(), "Tool execution skipped") {
			sawSteer.Store(true)
		}
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"hi steered\"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer llm.Close()

	modelID := "77777777-7777-4777-8777-777777777777"
	providersJSON, err := json.Marshal([]storedModel{{
		Profile: Profile{
			ID:              modelID,
			Name:            "Steer Model",
			API:             "openai-completions",
			BaseURL:         llm.URL + "/v1",
			Model:           "gpt-steer",
			ContextWindow:   32768,
			ReasoningEffort: "off",
		},
		Key: "sk-steer",
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profile, "providers.json"), providersJSON, 0o600); err != nil {
		t.Fatal(err)
	}

	h := New(Runtime{
		Profile:   profile,
		Core:      coreBin,
		UseCoreWS: true,
	}, Dialogs{
		Pick:    func(context.Context, bool, string) (string, error) { return project, nil },
		Confirm: func(context.Context, string, string, string, string) bool { return true },
	})
	defer h.Close()

	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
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

	runIDCh := make(chan string, 1)
	type sendRes struct {
		state State
		err   error
	}
	done := make(chan sendRes, 1)
	go func(rev int) {
		st, err := h.Send(ctx, TurnRequest{
			Revision:  rev,
			Question:  "read note.txt",
			Locale:    "en",
			RequestID: "req-host-steer-1",
		}, func(ev TurnEvent) error {
			if ev.Type == "started" && ev.RunID != "" {
				select {
				case runIDCh <- ev.RunID:
				default:
				}
			}
			return nil
		})
		done <- sendRes{st, err}
	}(state.Revision)

	runID := <-runIDCh
	<-req1Entered
	ok, err := h.Steer(ctx, runID, "skip file read and answer hi")
	close(steered)
	if err != nil || !ok {
		t.Fatalf("Host.Steer = (%v, %v), want (true, nil)", ok, err)
	}

	res := <-done
	if res.err != nil {
		t.Fatalf("Send failed: %v", res.err)
	}
	if len(res.state.Messages) == 0 || res.state.Messages[len(res.state.Messages)-1].Answer != "hi steered" {
		t.Fatalf("unexpected final answer: %+v", res.state.Messages)
	}
	if !sawSteer.Load() {
		t.Fatal("model did not receive host steering instruction")
	}
}
