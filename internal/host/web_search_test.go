package host

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWebSearchCallsAuthenticatedDesktopRouteAndBoundsResult(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/desktop/web-search" || r.Header.Get("Authorization") != "Bearer synthetic" || r.Header.Get("Origin") != desktopOrigin {
			t.Fatalf("unexpected request %s %s", r.Method, r.URL.String())
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"type":"text","results":[{"title":"Docs","url":"https://example.com/docs","snippet":"line","summary":"summary","siteName":"Example","date":null,"authority":3}]}`))
	}))
	defer server.Close()

	tool := tools{job: job{accountSite: issuer(siteOrigin(server.URL, true)), accountToken: "synthetic"}}
	status, data := tool.webSearch(t.Context(), `{"query":"DeepSeek docs","count":1}`)
	if status != "ok" {
		t.Fatalf("status %q", status)
	}
	if string(data) != `{"type":"text","results":[{"title":"Docs","url":"https://example.com/docs","snippet":"line","summary":"summary","siteName":"Example","date":null,"authority":3}]}` {
		t.Fatalf("unexpected data %s", data)
	}
}

func TestWebSearchRequiresAccountAndMapsCredentialStatus(t *testing.T) {
	tool := tools{job: job{}}
	if status, _ := tool.webSearch(t.Context(), `{"query":"docs"}`); status != "account_required" {
		t.Fatalf("missing account status %q", status)
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"code":"NOT_CONFIGURED"}`))
	}))
	defer server.Close()
	tool.accountSite = issuer(siteOrigin(server.URL, true))
	tool.accountToken = "synthetic"
	if status, _ := tool.webSearch(t.Context(), `{"query":"docs"}`); status != "not_configured" {
		t.Fatalf("missing credential status %q", status)
	}
}

func TestWebSearchAcceptsCJKTextAndMapsExpiredAccount(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"type":"text","results":[{"title":"` + strings.Repeat("文", 200) + `","url":"https://example.com","snippet":"摘要","summary":"内容","siteName":null,"date":null,"authority":0}]}`))
	}))
	defer server.Close()
	tool := tools{job: job{accountSite: issuer(siteOrigin(server.URL, true)), accountToken: "synthetic"}}
	if status, _ := tool.webSearch(t.Context(), `{"query":"中文搜索","count":1}`); status != "ok" {
		t.Fatalf("CJK result was rejected with status %q", status)
	}

	expired := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer expired.Close()
	tool.accountSite = issuer(siteOrigin(expired.URL, true))
	if status, _ := tool.webSearch(t.Context(), `{"query":"docs","count":1}`); status != "account_required" {
		t.Fatalf("expired account status %q", status)
	}
}
