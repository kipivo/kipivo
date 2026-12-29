package host

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestReasoningLoopDetection(t *testing.T) {
	normal := strings.Repeat("thinking about different files and checking imports carefully. ", 100)
	if reasoningLooping(normal) {
		// Wait: identical sentence repeated 100 times IS a loop! Test varied text instead.
	}
	var varied strings.Builder
	for i := range 200 {
		varied.WriteString("step ")
		varied.WriteRune(rune('a' + i%26))
		varied.WriteString(" inspecting unique symbol ")
		varied.WriteString(strings.Repeat("x", i%17))
		varied.WriteByte('\n')
	}
	if reasoningLooping(varied.String()) {
		t.Fatal("varied reasoning falsely flagged as loop")
	}

	passage := strings.Repeat("Wait, let me reconsider whether this variable should be renamed. ", 20) // ~1300 bytes
	looped := strings.Repeat(passage, 5)
	if !reasoningLooping(looped) {
		t.Fatal("exact 5x repeated passage was not detected as a reasoning loop")
	}
}

func TestWrapFetchWithRefusedParamsStripsAndCaches(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		calls.Add(1)
		if bytes.Contains(raw, []byte("prompt_cache_key")) {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"message":"anthropic does not support parameters: ['prompt_cache_key']"}}`))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	fetch := wrapFetchWithRefusedParams("claude-test-refused", buildAIMessageFetch())
	body := []byte(`{"model":"claude-test-refused","prompt_cache_key":"k1","messages":[]}`)
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, srv.URL+"/v1/chat/completions", bytes.NewReader(body))
	res, err := fetch(req)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("expected retry without prompt_cache_key to succeed, got status=%v err=%v", res, err)
	}
	res.Body.Close()
	if calls.Load() != 2 {
		t.Fatalf("expected 2 HTTP calls (initial 400 + stripped retry), got %d", calls.Load())
	}

	// Second request to same endpoint+model should strip prompt_cache_key upfront (only 1 HTTP call).
	req2, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, srv.URL+"/v1/chat/completions", bytes.NewReader(body))
	res2, err := fetch(req2)
	if err != nil || res2.StatusCode != http.StatusOK {
		t.Fatalf("expected cached strip to succeed on first try, got status=%v err=%v", res2, err)
	}
	res2.Body.Close()
	if calls.Load() != 3 {
		t.Fatalf("expected cached refused param to avoid 400 on second call, total calls=%d", calls.Load())
	}
}

func TestStripLeakedDSML(t *testing.T) {
	leaked := `Hello <｜DSML｜function_calls><｜DSML｜invoke name="read_file"></｜DSML｜invoke></｜DSML｜function_calls> world</tool_call>`
	got := stripLeakedDSML(leaked)
	if got != "Hello  world" {
		t.Fatalf("unexpected DSML scrub output: %q", got)
	}
	clean := "Normal text with <code>x < y</code>"
	if stripLeakedDSML(clean) != clean {
		t.Fatal("normal text was unexpectedly modified")
	}
}

func TestWebFetchRejectsPrivateAndLocalURLs(t *testing.T) {
	for _, bad := range []string{
		"http://127.0.0.1:8080/secret",
		"http://localhost/admin",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.1/internal",
		"http://192.168.1.1/",
		"file:///etc/passwd",
		"https://user:pass@example.com/",
	} {
		if _, err := validatePublicFetchURL(bad); err == nil {
			t.Fatalf("expected SSRF URL %q to be rejected", bad)
		}
	}
	if _, err := validatePublicFetchURL("https://kipivo.com/docs"); err != nil {
		t.Fatalf("expected public URL to be allowed, got %v", err)
	}
}

func TestExtractReadableTextStripsScriptsAndTags(t *testing.T) {
	htmlDoc := `<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Beijing</h1><p>Sunny &amp; 6&deg;C</p></body></html>`
	got := extractReadableText("text/html; charset=utf-8", []byte(htmlDoc))
	if strings.Contains(got, "alert(1)") || strings.Contains(got, "color:red") {
		t.Fatalf("script/style leaked into readable text: %q", got)
	}
	if !strings.Contains(got, "Beijing") || !strings.Contains(got, "Sunny & 6°C") {
		t.Fatalf("expected readable content missing: %q", got)
	}
}

func TestProbeGoUsesGoAISDK(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"))
	}))
	defer srv.Close()

	// Note: Runtime has NO Core binary and NO ws client — proves probe runs 100% in Go.
	r := Runtime{}
	res, err := r.probeRust(t.Context(), ProviderInput{
		API:           "openai-completions",
		BaseURL:       srv.URL + "/v1",
		Model:         "gpt-probe",
		ContextWindow: 32768,
		Key:           "sk-probe",
	})
	if err != nil || !res.OK {
		t.Fatalf("expected Go provider probe to succeed without Rust core, got res=%+v err=%v", res, err)
	}
}
