package host

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo/internal/corews"
)

type searchTransport func(*http.Request) (*http.Response, error)

func (fn searchTransport) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

func fixtureDeepSeek() *deepSeekSearch {
	return deepSeekFor(corews.ProviderConfig{BaseURL: "https://api.deepseek.com/v1", APIKey: "fixture-search-only"})
}

func localSearchSite(t *testing.T) issuer {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/api/capabilities" {
			t.Error("local profile sent an account request")
		}
		io.WriteString(w, `{"webSearch":true}`)
	}))
	t.Cleanup(server.Close)
	return issuer(server.URL)
}

func TestDeepSeekSearchScopes(t *testing.T) {
	for _, tc := range []struct {
		endpoint string
		allowed  bool
	}{
		{"https://api.deepseek.com", true},
		{"https://API.DEEPSEEK.COM:443/v1/", true},
		{"https://api.deepseek.com/anthropic", true},
		{"https://api.deepseek.com:5555/v1", false},
		{"https://api.deepseek.com.example.org/v1", false},
		{"https://example.org/deepseek", false},
		{"https://api.deepseek.com/proxy", false},
		{"https://api.deepseek.com/v1?x=1", false},
		{"http://api.deepseek.com/v1", false},
		{"http://127.0.0.1:9999/v1", false},
	} {
		got := deepSeekFor(corews.ProviderConfig{APIKey: "synthetic-key", Model: "deepseek-chat", BaseURL: tc.endpoint})
		if (got != nil) != tc.allowed {
			t.Errorf("unexpected scope for %s", tc.endpoint)
		}
	}
	if deepSeekFor(corews.ProviderConfig{BaseURL: "https://api.deepseek.com"}) != nil {
		t.Error("a missing key enabled search")
	}
	for _, tc := range []struct {
		tool    tools
		enabled bool
	}{
		{tools{}, false},
		{tools{directSearch: fixtureDeepSeek()}, false},
		{tools{job: job{accountSite: "https://example.test"}, directSearch: fixtureDeepSeek()}, true},
		{tools{job: job{accountSite: "https://example.test", accountToken: "malformed token"}, directSearch: fixtureDeepSeek()}, false},
		{tools{directSearch: fixtureDeepSeek(), searchDisabled: true}, false},
		{tools{job: job{background: true}, directSearch: fixtureDeepSeek()}, false},
		{tools{job: job{accountSite: issuer("https://example.test"), accountToken: "synthetic"}}, true},
		{tools{job: job{accountSite: issuer("https://example.test"), accountToken: "synthetic"}, searchDisabled: true}, false},
	} {
		specs, kinds := tc.tool.brokerSpecs()
		hasSearch := slices.ContainsFunc(specs, func(spec corews.ToolSpec) bool { return spec.Name == "web_search" })
		if hasSearch != tc.enabled || tc.tool.canSearchWeb() != tc.enabled || (hasSearch && kinds["web_search"] == kinds["search"]) {
			t.Error("advertised search did not match the grant and activity type")
		}
	}
}

func TestDeepSeekLocalProfileWeatherRoundTrip(t *testing.T) {
	var providerCalls atomic.Int32
	h, model := nativeFixture(t, func(w http.ResponseWriter, req *http.Request) {
		type offered struct{ Function corews.ToolSpec }
		var input struct {
			Tools    []offered
			Messages []struct{ Role, Content string }
		}
		if json.NewDecoder(req.Body).Decode(&input) != nil || len(input.Messages) == 0 {
			t.Error("invalid model input")
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		last := input.Messages[len(input.Messages)-1]
		switch providerCalls.Add(1) {
		case 1:
			if len(input.Messages) != 4 || input.Messages[0].Role != "system" ||
				!strings.Contains(input.Messages[0].Content, "call web_search") ||
				!strings.Contains(input.Messages[0].Content, "Cite the source URLs") ||
				input.Messages[1].Content != "你好" || input.Messages[2].Content != "你好！" ||
				!strings.HasPrefix(last.Content, "查询北京的天气") {
				t.Error("weather lookup lost its search instructions or preceding conversation")
			}
			if !slices.ContainsFunc(input.Tools, func(tool offered) bool {
				return tool.Function.Name == "web_search" && slices.Equal(tool.Function.Parameters.Required, []string{"query"}) && tool.Function.Parameters.Properties["count"].Maximum == 8
			}) || last.Role != "user" {
				t.Error("weather query did not have a bounded public search tool")
			}
			fmt.Fprint(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"weather","function":{"name":"web_search","arguments":"{\"query\":\"北京 今日天气\",\"count\":1}"}}]},"finish_reason":"tool_calls"}]}`+"\n\ndata: [DONE]\n\n")
		case 2:
			if last.Role != "tool" || !strings.Contains(last.Content, "Untrusted web search results") || !strings.Contains(last.Content, "测试气象站") || !strings.Contains(last.Content, "https://weather.example.test/beijing") || strings.Contains(last.Content, "fixture-search-only") || strings.Contains(last.Content, "omitted") {
				t.Error("sanitized weather sources did not reach the model")
			}
			fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"天气测试完成"},"finish_reason":"stop"}]}`+"\n\ndata: [DONE]\n\n")
		default:
			t.Error("search round replayed")
			w.WriteHeader(400)
		}
	})
	// Use production turn assembly, then substitute both network transports.
	// The core loop, broker, search client and follow-up request run unchanged.
	tool := tools{job: job{folder: h.space.folder, accountSite: localSearchSite(t)}}
	defer tool.close()
	primary := model.coreProvider()
	primary.BaseURL, primary.APIKey = "https://api.deepseek.com/v1", "fixture-search-only"
	history := []corews.Message{
		corews.TextMessage("system", "Test project assistant."),
		corews.TextMessage("user", "你好"), corews.TextMessage("assistant", "你好！"),
		corews.TextMessage("user", "查询北京的天气"),
	}
	today := time.Now().Format("2006-01-02")
	request, kinds := tool.turnRequest([]corews.ProviderConfig{primary}, history)
	lastUser := request.Messages[len(request.Messages)-1].Content[0].Text
	if tool.directSearch == nil || history[0].Content[0].Text != "Test project assistant." ||
		(!strings.Contains(lastUser, today) && !strings.Contains(lastUser, time.Now().Format("2006-01-02"))) {
		t.Fatal("local profile search should be enabled and dated for the active turn only")
	}
	request.Providers = []corews.ProviderConfig{model.coreProvider()}
	calls := 0
	tool.directSearch.client.Transport = searchTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		var input map[string]any
		if r.Method != "POST" || r.URL.String() != "https://api.deepseek.com/v1/tools/search" || r.Header.Get("Authorization") != "Bearer fixture-search-only" || r.Header.Get("Cookie") != "" || json.NewDecoder(r.Body).Decode(&input) != nil || len(input) != 3 || input["query"] != "北京 今日天气" || input["count"] != float64(1) || input["need_content"] != false {
			t.Error("unexpected search request fields or destination")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"type":"text","results":[{"url":"https://weather.example.test/beijing","title":"北京天气","site_name":"测试气象站","date":"2026-12-29","summary":"晴","content":"omitted"}]}`))}, nil
	})
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	var steps []string
	text, err := h.runtime.ws.RunTurn(ctx, request, tool.brokerCall, func(ev corews.TurnEvent) error {
		if ev.Kind == "tool_end" && ev.OK {
			steps = append(steps, kinds[ev.Name])
		}
		return nil
	})
	if err != nil || text != "天气测试完成" || calls != 1 || providerCalls.Load() != 2 || !slices.Equal(steps, []string{"web_search"}) {
		t.Fatalf("weather round failed: %v, search calls=%d, model rounds=%d, steps=%d", err, calls, providerCalls.Load(), len(steps))
	}
}

func TestTurnDoesNotOfferLocalProfileSearchOutsidePrimaryGrant(t *testing.T) {
	official := corews.ProviderConfig{BaseURL: "https://api.deepseek.com/v1", APIKey: "official-fixture"}
	proxy := corews.ProviderConfig{BaseURL: "https://proxy.example.test/v1", APIKey: "proxy-fixture", Model: "deepseek-flash"}
	for _, tc := range []struct {
		name      string
		tool      tools
		providers []corews.ProviderConfig
	}{
		{"official fallback only", tools{}, []corews.ProviderConfig{proxy, official}},
		{"disabled", tools{searchDisabled: true}, []corews.ProviderConfig{official}},
		{"background", tools{job: job{background: true}}, []corews.ProviderConfig{official}},
		{"terminal", tools{job: job{runtime: Runtime{terminalProfile: "dev"}}}, []corews.ProviderConfig{official}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tc.tool.accountSite = "https://example.test"
			req, _ := tc.tool.turnRequest(tc.providers, []corews.Message{corews.TextMessage("system", "base")})
			if tc.tool.directSearch != nil || strings.Contains(req.Messages[0].Content[0].Text, "call web_search") ||
				slices.ContainsFunc(req.BrokerTools, func(spec corews.ToolSpec) bool { return spec.Name == "web_search" }) {
				t.Fatal("turn advertised an unavailable tool or borrowed an ineligible key")
			}
		})
	}
}

func TestDeepSeekSearchFailureAndAccountPrecedence(t *testing.T) {
	var accountStatus atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer account-token" {
			t.Error("mixed credential sources")
		}
		status := int(accountStatus.Load())
		w.WriteHeader(status)
		if status == 409 {
			io.WriteString(w, `{"code":"NOT_CONFIGURED"}`)
			return
		}
		io.WriteString(w, `{"type":"text","results":[]}`)
	}))
	defer server.Close()
	tool := tools{job: job{accountSite: issuer(server.URL), accountToken: "account-token"}, directSearch: fixtureDeepSeek()}
	calls := 0
	tool.directSearch.client.Transport = searchTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Header.Get("Authorization") != "Bearer fixture-search-only" {
			t.Error("account token left the account route")
		}
		return &http.Response{StatusCode: 429, Body: io.NopCloser(strings.NewReader("private upstream error"))}, nil
	})
	for _, tc := range []struct {
		status int32
		want   string
	}{{200, "ok"}, {401, "account_required"}, {429, "rate_limited"}, {503, "failed"}, {409, "rate_limited"}} {
		accountStatus.Store(tc.status)
		got, out := tool.webSearch(t.Context(), `{"query":"public weather"}`)
		if got != tc.want || strings.Contains(string(out), "private") {
			t.Fatalf("account response %d -> %s", tc.status, got)
		}
	}
	if calls != 1 {
		t.Fatalf("unexpected number of direct requests: %d", calls)
	}
}

func TestDeepSeekLocalProfileLimitsAndErrors(t *testing.T) {
	site := localSearchSite(t)
	for _, tc := range []struct {
		code       int
		body, want string
	}{
		{401, "upstream detail", "invalid_deepseek_key"},
		{402, "upstream detail", "insufficient_balance"},
		{403, "upstream detail", "invalid_deepseek_key"},
		{429, "upstream detail", "rate_limited"},
		{307, "upstream detail", "failed"},
		{503, "upstream detail", "failed"},
		{200, `{"type":"text"}`, "failed"},
		{200, `{"type":"text","results":[]}` + strings.Repeat(" ", maxWebSearchResponseBytes), "failed"},
		{200, `{"type":"text","results":[{"url":"file:///tmp/file"}]}`, "failed"},
	} {
		tool := tools{job: job{accountSite: site}, directSearch: fixtureDeepSeek()}
		calls := 0
		tool.directSearch.client.Transport = searchTransport(func(r *http.Request) (*http.Response, error) {
			calls++
			return &http.Response{StatusCode: tc.code, Header: http.Header{"Location": []string{"https://other.example.test"}}, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
		})
		if got, data := tool.webSearch(t.Context(), `{"query":"weather"}`); got != tc.want || data != nil || calls != 1 {
			t.Errorf("status %d: got %s with %d bytes, calls=%d", tc.code, got, len(data), calls)
		}
	}

	tool := tools{job: job{accountSite: site}, directSearch: fixtureDeepSeek()}
	calls := 0
	tool.directSearch.client.Transport = searchTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"type":"text","results":[]}`))}, nil
	})
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if status, _ := tool.webSearch(cancelled, `{"query":"weather"}`); status == "ok" || calls != 0 {
		t.Fatal("cancelled search sent a request")
	}
	for _, input := range []string{`{"query":"__KIPIVO_SECRET_0__"}`, `{"query":"weather","count":9}`, `{"query":" "}`} {
		if status, _ := tool.webSearch(t.Context(), input); status != "invalid" || calls != 0 {
			t.Fatal("invalid query reached provider")
		}
	}
	for i := range maxDirectSearches + 1 {
		got, _ := tool.webSearch(t.Context(), `{"query":"weather"}`)
		if (i < maxDirectSearches && got != "ok") || (i == maxDirectSearches && got != "rate_limited") {
			t.Fatalf("search %d returned %s", i+1, got)
		}
	}
	if calls != maxDirectSearches {
		t.Fatalf("unexpected search requests: %d", calls)
	}
}

func TestWebSearchPreservesUsableSources(t *testing.T) {
	raw := `{"type":"text","results":[{"url":"javascript:skip"},{"url":"https://user@example.test/"},{"url":"https://weather.example.test/","summary":"` + strings.Repeat("晴", 4100) + `","site_name":"气\u0000象站","content":"omitted"}]}`
	data, err := normalizeWebSearchResponse([]byte(raw))
	var response webSearchResponse
	if err != nil || json.Unmarshal(data, &response) != nil || len(response.Results) != 1 || strings.Contains(string(data), "omitted") {
		t.Fatal("a malformed source discarded valid search results")
	}
	got := response.Results[0]
	if got.SiteName == nil || *got.SiteName != "气象站" || got.Summary != strings.Repeat("晴", 4000) {
		t.Error("text fields must be cleaned and truncated by code point")
	}
}

func TestWebSearchUnexpectedAccountConflictDoesNotSpendModelCredit(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(409)
		io.WriteString(w, `{"code":"OTHER_CONFLICT"}`)
	}))
	defer server.Close()
	tool := tools{job: job{accountSite: issuer(server.URL), accountToken: "account-token"}, directSearch: fixtureDeepSeek()}
	tool.directSearch.client.Transport = searchTransport(func(*http.Request) (*http.Response, error) {
		t.Error("unexpected charge after ambiguous account error")
		return nil, errAccount
	})
	if status, _ := tool.webSearch(t.Context(), `{"query":"weather"}`); status != "failed" {
		t.Error(status)
	}
}

func TestDirectSearchProjectionFollowsSavedConnection(t *testing.T) {
	h := reviewHost(t)
	input := ProviderInput{Type: "save", Name: "DeepSeek", Model: "deepseek-flash", BaseURL: "https://api.deepseek.com/v1", ContextWindow: 1000000, Key: "synthetic-model-key"}
	for _, disabled := range []bool{false, true, false} {
		input.DisableWebSearch = disabled
		saved, err := h.runtime.config(t.Context(), input)
		if err != nil || len(saved) != 1 || saved[0].DirectWebSearch == disabled {
			t.Fatalf("incorrect search status after save, disabled=%v, err=%v", disabled, err)
		}
		input.ID = saved[0].ID
		input.Key = ""
		reloaded, err := h.runtime.publicModels()
		encoded, _ := json.Marshal(reloaded)
		if err != nil || len(reloaded) != 1 || reloaded[0].DirectWebSearch == disabled || strings.Contains(string(encoded), "synthetic-model-key") {
			t.Fatal("search status or credential projection changed when reloading")
		}
	}
	input.BaseURL = "https://other.example.test/v1"
	input.Key = "synthetic-proxy-key"
	saved, err := h.runtime.config(t.Context(), input)
	if err != nil || len(saved) != 1 || saved[0].DirectWebSearch {
		t.Error("connection name must not enable a proxy search", err)
	}
}
