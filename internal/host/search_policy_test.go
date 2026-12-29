package host

import (
	"context"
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

func TestLocalProfileSearchRequiresFreshServicePermission(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
		want   string
	}{
		{"enabled", 200, `{"webSearch":true,"other":"ignored"}`, "ok"},
		{"revoked", 200, `{"webSearch":false}`, "search_unavailable"},
		{"missing", 200, `{}`, "search_unavailable"},
		{"invalid", 200, `{"webSearch":"true"}`, "search_unavailable"},
		{"redirect", 302, "", "search_unavailable"},
		{"oversized", 200, `{"webSearch":true}` + strings.Repeat(" ", 64<<10), "search_unavailable"},
		{"unavailable", 503, `{"webSearch":true}`, "search_unavailable"},
	}
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		i := int(requests.Add(1)) - 1
		if i >= len(cases) || r.Method != "GET" || r.RequestURI != "/api/capabilities" || r.ContentLength != 0 ||
			r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || r.Header.Get("Origin") != "" {
			t.Error("unexpected public capability request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		test := cases[i]
		if test.status == http.StatusFound {
			w.Header().Set("Location", "/redirect")
		}
		w.WriteHeader(test.status)
		io.WriteString(w, test.body)
	}))
	defer server.Close()
	tool := tools{job: job{accountSite: issuer(server.URL)}, directSearch: fixtureDeepSeek()}
	calls := 0
	tool.directSearch.client.Transport = searchTransport(func(*http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"type":"text","results":[]}`))}, nil
	})
	for i, test := range cases {
		got, data := tool.webSearch(t.Context(), `{"query":"local test query"}`)
		if got != test.want || (got == "ok") != (data != nil) || calls != 1 || int(requests.Load()) != i+1 {
			t.Fatalf("%s: status=%s, public checks=%d, searches=%d", test.name, got, requests.Load(), calls)
		}
	}
	server.Close()
	if got, _ := tool.webSearch(t.Context(), `{"query":"weather"}`); got == "ok" || calls != 1 {
		t.Fatal("used a cached grant when the service was unreachable")
	}
}

func TestDesktopSearchDisabledLocally(t *testing.T) {
	t.Setenv("WEB_SEARCH_ENABLED", "false")
	r, err := Discover()
	if err != nil {
		t.Fatal(err)
	}
	for _, token := range []string{"", "test-account"} {
		h := reviewHost(t)
		h.runtime.webSearchDisabled = r.webSearchDisabled
		h.auth.site = "https://example.test"
		h.auth.token = token
		if !h.snapshot().WebSearchDisabled {
			t.Fatal("disabled desktop exposed search settings")
		}
		if _, _, _, err := h.webSearchSession(h.space.version, true); err != errCredential {
			t.Fatal("disabled desktop allowed an account key change")
		}
		tool := tools{job: job{runtime: r, accountSite: "https://example.test", accountToken: token}}
		req, _ := tool.turnRequest([]corews.ProviderConfig{{BaseURL: "https://api.deepseek.com", APIKey: "synthetic-only"}}, []corews.Message{corews.TextMessage("system", "base")})
		if tool.canSearchWeb() || tool.directSearch != nil || slices.ContainsFunc(req.BrokerTools, func(s corews.ToolSpec) bool { return s.Name == "web_search" }) {
			t.Fatal("disabled desktop offered a lookup")
		}
	}
}

func TestLocalProfileSearchDeadlineAndQuota(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		<-r.Context().Done()
	}))
	defer server.Close()
	tool := tools{job: job{accountSite: issuer(server.URL)}, directSearch: fixtureDeepSeek()}
	tool.directSearch.client.Transport = searchTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("contacted provider without permission")
		return nil, nil
	})
	ctx, cancel := context.WithTimeout(t.Context(), 250*time.Millisecond)
	defer cancel()
	if got, _ := tool.webSearch(ctx, `{"query":"weather"}`); got != "search_unavailable" || ctx.Err() != context.DeadlineExceeded || requests.Load() != 1 {
		t.Fatal("lookup did not respect the deadline on the capability check")
	}
	tool.directSearch.remaining = 0
	if got, _ := tool.webSearch(t.Context(), `{"query":"weather"}`); got != "rate_limited" || requests.Load() != 1 {
		t.Fatal("exhausted turn issued another permission request")
	}
}

func TestUnverifiedAccountCannotSearchAsLocalProfile(t *testing.T) {
	h := reviewHost(t)
	h.space.sources.profiles = []Profile{{ID: "builtin", Name: "Local"}}
	h.space.startChat("builtin")
	h.auth.site = "https://example.test"
	for _, token := range []string{"", "test-account"} {
		h.auth.installViewer(viewer{}, "offline", token, "retry")
		turn, err := h.captureTurn(TurnRequest{Question: "weather"}, func() {})
		if err != nil {
			t.Fatal(err)
		}
		tool := tools{job: turn.job, directSearch: fixtureDeepSeek()}
		if tool.canSearchWeb() || turn.job.accountToken != "" {
			t.Fatal("unverified account enabled web search or retained the bearer")
		}
	}
}
