package tools

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo.local/desktop/internal/apperr"
)

func TestLiveWebExecutorSearchFetchEmptyErrorsAndSSRFRedirectBlock(t *testing.T) {
	ctx := context.Background()

	var blockedHits atomic.Int64
	privateTarget := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		blockedHits.Add(1)
		fmt.Fprint(w, "SECRET_INTERNAL_SERVICE")
	}))
	defer privateTarget.Close()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search":
			q := r.URL.Query().Get("q")
			if q == "empty" {
				fmt.Fprint(w, `<html><body>No matches</body></html>`)
				return
			}
			if q == "fail500" {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			fmt.Fprint(w, `<html><body>
				<a class="result__a" href="https://example.com/doc1">Kipivo Doc One</a>
				<a class="result__a" href="http://127.0.0.1/internal">Should Be Filtered</a>
			</body></html>`)
		case "/page":
			fmt.Fprint(w, `<html><head><title>Article Title</title><style>body{color:red}</style></head><body><script>alert(1)</script><p>Hello clean text.</p></body></html>`)
		case "/redirect-private":
			http.Redirect(w, r, privateTarget.URL, http.StatusFound)
		}
	}))
	defer srv.Close()

	// Use nil lookupIP for search/page parsing (validates public hostnames without DNS).
	exec := &LiveWebExecutor{
		searchEndpoint: srv.URL + "/search",
		httpClient:     srv.Client(),
	}
	reg := NewDefaultRegistry(nil)

	// 1. Search returns validated public results and filters private/loopback links.
	callSearch, specSearch, err := reg.ValidateProposal("web_search", []byte(`{"query":"kipivo"}`))
	if err != nil {
		t.Fatalf("validate search: %v", err)
	}
	resSearch, err := exec.Execute(ctx, callSearch, specSearch)
	if err != nil {
		t.Fatalf("execute search: %v", err)
	}
	if len(resSearch.Sources) != 1 || resSearch.Sources[0].URL != "https://example.com/doc1" || resSearch.Sources[0].Title != "Kipivo Doc One" {
		t.Fatalf("unexpected search sources: %+v", resSearch.Sources)
	}

	// 2. Empty search result returns clean empty state without error.
	callEmpty, _, _ := reg.ValidateProposal("web_search", []byte(`{"query":"empty"}`))
	resEmpty, err := exec.Execute(ctx, callEmpty, specSearch)
	if err != nil || len(resEmpty.Sources) != 0 || !strings.Contains(resEmpty.Content, "No public web results") {
		t.Fatalf("expected clean empty search result, got res=%+v err=%v", resEmpty, err)
	}

	// 3. HTTP 500 returns PROVIDER_UNAVAILABLE with search_http_error display key.
	callFail, _, _ := reg.ValidateProposal("web_search", []byte(`{"query":"fail500"}`))
	_, err = exec.Execute(ctx, callFail, specSearch)
	var ae *apperr.Error
	if err == nil || !isAppErr(err, &ae) || ae.Code != apperr.CodeProviderUnavailable || ae.DisplayKey != "tools.search_http_error" {
		t.Fatalf("expected search_http_error, got %v", err)
	}

	// 4. Fetch extracts title, strips <script>/<style>, and returns clean text.
	fetchSpec, _ := reg.Get("fetch_content")
	fetchCall := ValidatedCall{
		ToolName:      "fetch_content",
		Capability:    CapFetchContent,
		Destination:   "example.com",
		CanonicalJSON: []byte(fmt.Sprintf(`{"url":%q}`, srv.URL+"/page")),
	}
	resFetch, err := exec.Execute(ctx, fetchCall, fetchSpec)
	if err != nil {
		t.Fatalf("execute fetch: %v", err)
	}
	if !strings.Contains(resFetch.Content, "Hello clean text.") || strings.Contains(resFetch.Content, "alert(1)") || strings.Contains(resFetch.Content, "color:red") {
		t.Fatalf("expected sanitized text, got %q", resFetch.Content)
	}
	if len(resFetch.Sources) != 1 || resFetch.Sources[0].Title != "Article Title" {
		t.Fatalf("expected extracted title 'Article Title', got %+v", resFetch.Sources)
	}

	// 5. Redirect to private loopback IP is blocked by NewBoundedWebClient with 0 requests to privateTarget!
	boundedClient := NewBoundedWebClient(5*time.Second, 3, func(host string) ([]net.IP, error) {
		return []net.IP{net.ParseIP("127.0.0.1")}, nil
	})
	ssrfExec := &LiveWebExecutor{
		searchEndpoint: srv.URL + "/search",
		httpClient:     boundedClient,
	}
	redirCall := ValidatedCall{
		ToolName:      "fetch_content",
		Capability:    CapFetchContent,
		Destination:   "public.example",
		CanonicalJSON: []byte(fmt.Sprintf(`{"url":%q}`, srv.URL+"/redirect-private")),
	}
	_, ssrfErr := ssrfExec.Execute(ctx, redirCall, fetchSpec)
	if ssrfErr == nil || blockedHits.Load() != 0 {
		t.Fatalf("expected SSRF redirect blocked with 0 hits to privateTarget, got err=%v hits=%d", ssrfErr, blockedHits.Load())
	}
}
