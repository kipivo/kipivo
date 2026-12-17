package tools

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
)

type searchTransport func(*http.Request) *http.Response

func (f searchTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r), nil }
func reply(code int, data string) *http.Response {
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(data)), Header: make(http.Header)}
}
func searchProbe(t *testing.T, ctx context.Context, plan SearchPlan, transport searchTransport) (ToolResult, error) {
	t.Helper()
	l := NewConfiguredWebExecutor("", func(context.Context) (SearchPlan, SearchKeyFunc, error) {
		return plan, func(_ context.Context, engine string) (string, error) { return engine + "-temporary", nil }, nil
	})
	l.httpClient = &http.Client{Transport: transport}
	call, spec, err := NewDefaultRegistry(nil).ValidateProposal("web_search", []byte(`{"query":"one & 二","limit":2}`))
	if err != nil {
		t.Fatal(err)
	}
	return l.Execute(ctx, call, spec)
}

func TestSearchProvidersAndFailover(t *testing.T) {
	const hit = `{"title":"Example","url":"https://example.org/a","content":"Evidence","description":"Evidence"}`
	const results = `{"results":[{"url":"http://127.0.0.1/blocked"},` + hit + "," + hit + `,{"url":"https://example.org/b"},{"url":"https://example.org/c"}]}`
	for _, src := range []string{Brave, Tavily, SearxNG} {
		t.Run(src, func(t *testing.T) {
			calls := 0
			res, err := searchProbe(t, t.Context(), SearchPlan{src, DuckDuckGo, "https://search.example.org/path/"}, func(r *http.Request) *http.Response {
				calls++
				if strings.Contains(r.URL.String(), "temporary") || r.Header.Get("Accept") != "application/json" {
					t.Fatal("credentials in URL or incorrect format")
				}
				if src != Tavily && (r.Method != "GET" || r.URL.Query().Get("q") != "one & 二" || r.Header.Get("Authorization") != "") {
					t.Fatal("invalid GET")
				}
				if src != Brave && r.Header.Get("X-Subscription-Token") != "" {
					t.Fatal("cross-engine credentials")
				}
				switch src {
				case Brave:
					if r.URL.Host != "api.search.brave.com" || r.URL.Path != "/res/v1/web/search" || r.Header.Get("X-Subscription-Token") != "brave-temporary" || r.URL.Query().Get("count") != "2" {
						t.Fatal("Brave request")
					}
					return reply(200, `{"web":`+results+"}")
				case Tavily:
					var input struct {
						Query string
						Limit int `json:"max_results"`
					}
					if r.URL.String() != "https://api.tavily.com/search" || r.Method != "POST" || r.Header.Get("Authorization") != "Bearer tavily-temporary" || json.NewDecoder(r.Body).Decode(&input) != nil || input.Query != "one & 二" || input.Limit != 2 {
						t.Fatal("Tavily request")
					}
				case SearxNG:
					if r.URL.Host != "search.example.org" || r.URL.Path != "/path/search" || r.URL.Query().Get("format") != "json" {
						t.Fatal("SearXNG request")
					}
				}
				return reply(200, results)
			})
			if err != nil || calls != 1 || len(res.Sources) != 2 || res.Sources[1].URL != "https://example.org/b" || !strings.Contains(res.Content, "Evidence") {
				t.Fatal("invalid results", err)
			}
		})
	}
	for _, code := range []int{200, 307, 401, 429, 500} {
		n := 0
		res, err := searchProbe(t, t.Context(), SearchPlan{Brave, Tavily, ""}, func(r *http.Request) *http.Response {
			n++
			if n == 1 {
				resp := reply(code, `{"web":{"results":[]}}`)
				resp.Header.Set("Location", "https://unrelated.example/")
				return resp
			}
			if r.URL.Host != "api.tavily.com" || r.Header.Get("X-Subscription-Token") != "" {
				t.Fatal("forwarded a redirect or credential")
			}
			return reply(200, results)
		})
		if err != nil || n != 2 || len(res.Sources) != 2 || !strings.Contains(res.Content, Tavily) {
			t.Fatal("missing fallback", code, err)
		}
	}
}

func TestSearchBoundaries(t *testing.T) {
	for _, endpoint := range []string{"", "http://example.org", "https://localhost", "https://127.0.0.1", "https://[::1]", "https://10.3.4.5", "https://key@example.org", "https://example.org?token=x", "https://example.org/#key"} {
		if _, err := (SearchPlan{SearxNG, "none", endpoint}).Normalize(); err == nil {
			t.Error("unsafe instance accepted")
		}
	}
	for _, plan := range []SearchPlan{{"unknown", "auto", ""}, {Brave, Brave, ""}, {DuckDuckGo, "invalid", ""}} {
		if _, err := plan.Normalize(); err == nil {
			t.Fatal("invalid config accepted")
		}
	}
	// A blocked DNS destination must never send the query to a backup.
	lookups := 0
	live := NewConfiguredWebExecutor("", func(context.Context) (SearchPlan, SearchKeyFunc, error) {
		return SearchPlan{SearxNG, DuckDuckGo, "https://search.example.org"}, nil, nil
	})
	live.lookupIP = func(host string) ([]net.IP, error) { lookups++; return []net.IP{net.ParseIP("10.0.0.1")}, nil }
	call, spec, _ := NewDefaultRegistry(nil).ValidateProposal("web_search", []byte(`{"query":"test"}`))
	_, err := live.Execute(t.Context(), call, spec)
	var app *apperr.Error
	if !isAppErr(err, &app) || app.Code != apperr.CodeToolDenied || lookups != 1 {
		t.Fatal("private DNS target", err, lookups)
	}
	for _, tc := range []struct {
		name, backup string
		cancel       bool
	}{{"no fallback", "none", false}, {"cancel", "auto", true}} {
		t.Run(tc.name, func(t *testing.T) {
			n := 0
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			_, err := searchProbe(t, ctx, SearchPlan{Tavily, tc.backup, ""}, func(r *http.Request) *http.Response {
				n++
				if tc.cancel {
					cancel()
				}
				resp := reply(307, "")
				resp.Header.Set("Location", "https://unexpected.example/")
				return resp
			})
			if err == nil || n != 1 {
				t.Fatal("unexpected dispatch", err, n)
			}
		})
	}
}

func TestAutomaticSearchFallback(t *testing.T) {
	n := 0
	res, err := searchProbe(t, t.Context(), DefaultSearchPlan(), func(r *http.Request) *http.Response {
		n++
		switch r.URL.Host {
		case "html.duckduckgo.com":
			return reply(503, "")
		case "lite.duckduckgo.com":
			return reply(200, `<a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa" class='result-link'>Example</a>`)
		}
		t.Fatal("unexpected search source")
		return nil
	})
	if err != nil || len(res.Sources) != 1 || res.Sources[0].URL != "https://example.org/a" || n != 2 {
		t.Fatal("lite fallback", err)
	}
}

func TestBingSearch(t *testing.T) {
	const item = `<item><title>One &amp; Two</title><link>https://example.org/one</link><description>&lt;b&gt;Evidence&lt;/b&gt;</description></item>`
	const feed = `<?xml version="1.0"?><rss version="2.0"><channel><item><link>https://127.0.0.1/</link></item>` + item + item + `<item><link>https://example.org/two</link></item><item><link>https://example.org/three</link></item></channel></rss>`
	n := 0
	out, err := searchProbe(t, t.Context(), SearchPlan{Primary: Bing, Fallback: "none"}, func(r *http.Request) *http.Response {
		n++
		if r.Method != "GET" || r.URL.Host != "www.bing.com" || r.URL.Path != "/search" || r.URL.Query().Get("q") != "one & 二" || r.URL.Query().Get("format") != "rss" || len(r.URL.Query()) != 2 || r.Header.Get("Authorization") != "" || r.Header.Get("X-Subscription-Token") != "" || r.Header.Get("Cookie") != "" {
			t.Fatal("unexpected search request")
		}
		return reply(200, feed)
	})
	if err != nil || n != 1 || len(out.Sources) != 2 || out.Sources[0].Title != "One & Two" || out.Sources[0].Snippet != "Evidence" || out.Sources[1].URL != "https://example.org/two" {
		t.Fatal("bad RSS search results", err)
	}
	for _, location := range []string{"https://cn.bing.com/search", "https://bing.com.example.org/search", "http://www.bing.com/search", "https://example.org/", "https://www.bing.com:443/", "https://user@www.bing.com/"} {
		n = 0
		_, err := searchProbe(t, t.Context(), SearchPlan{Primary: Bing, Fallback: "none"}, func(r *http.Request) *http.Response {
			n++
			if n == 2 {
				return reply(200, feed)
			}
			resp := reply(302, "")
			resp.Header.Set("Location", location)
			return resp
		})
		if location == "https://cn.bing.com/search" {
			if n != 2 || err != nil {
				t.Fatal("regional redirect rejected", err)
			}
		} else if err == nil || n != 1 {
			t.Fatal("unexpected redirect")
		}
	}
	for _, body := range []string{"", "<html>challenge</html>", "<rss></rss>", `<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///nonexistent">]><rss><channel><item><title>&x;</title></item></channel></rss>`} {
		if _, err := searchProbe(t, t.Context(), SearchPlan{Primary: Bing, Fallback: "none"}, func(*http.Request) *http.Response { return reply(200, body) }); err == nil {
			t.Fatal("accepted malformed RSS")
		}
	}
}
