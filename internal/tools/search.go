package tools

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

const (
	DuckDuckGo = "duckduckgo"
	Bing       = "bing"
	Brave      = "brave"
	Tavily     = "tavily"
	SearxNG    = "searxng"
	lite       = "duckduckgo-lite"
)

type SearchPlan struct {
	Primary, Fallback, SearxURL string
}

// SearchSettingsFunc snapshots a profile's choices for a single search.
// Resolve API keys only for providers actually contacted.
type SearchSettingsFunc func(context.Context) (SearchPlan, SearchKeyFunc, error)
type SearchKeyFunc func(context.Context, string) (string, error)

func NewConfiguredWebExecutor(endpoint string, settings SearchSettingsFunc) *LiveWebExecutor {
	l := NewLiveWebExecutor(endpoint, nil)
	l.settings = settings
	return l
}

func DefaultSearchPlan() SearchPlan { return SearchPlan{Primary: DuckDuckGo, Fallback: "auto"} }

func (p SearchPlan) Normalize() (SearchPlan, error) {
	invalid := apperr.New(apperr.CodeUnsupportedCapability, "search.invalid_settings")
	valid := func(engine string) bool {
		return engine == DuckDuckGo || engine == Bing || engine == Brave || engine == Tavily || engine == SearxNG
	}
	if !valid(p.Primary) || p.Primary == p.Fallback || (p.Fallback != "none" && p.Fallback != "auto" && !valid(p.Fallback)) {
		return SearchPlan{}, invalid
	}
	p.SearxURL = strings.TrimSpace(p.SearxURL)
	if p.SearxURL != "" {
		u, err := ValidatePublicHTTPURL(p.SearxURL, nil)
		if err != nil || len(p.SearxURL) > 2048 || u.Scheme != "https" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.Contains(p.SearxURL, "#") {
			return SearchPlan{}, apperr.New(apperr.CodeToolDenied, "search.invalid_searx")
		}
		u.Path = strings.TrimRight(u.Path, "/")
		if !strings.HasSuffix(u.Path, "/search") {
			u.Path += "/search"
		}
		u.RawPath = ""
		p.SearxURL = u.String()
	} else if p.Primary == SearxNG || p.Fallback == SearxNG {
		return SearchPlan{}, apperr.New(apperr.CodeToolDenied, "search.invalid_searx")
	}
	return p, nil
}

func (l *LiveWebExecutor) executeSearch(ctx context.Context, call ValidatedCall, spec ToolSpec) (ToolResult, error) {
	var args webSearchArgs
	if json.Unmarshal(call.CanonicalJSON, &args) != nil || args.Query == "" || args.Limit < 0 || args.Limit > 10 {
		return ToolResult{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.invalid_arguments")
	}
	if args.Limit == 0 {
		args.Limit = 5
	}
	plan := DefaultSearchPlan()
	var key SearchKeyFunc
	if l.settings != nil {
		var err error
		plan, key, err = l.settings(ctx)
		if err != nil {
			return ToolResult{}, err
		}
		if plan, err = plan.Normalize(); err != nil {
			return ToolResult{}, err
		}
	}
	// An explicitly configured HTML endpoint must not silently forward
	// its queries to the public DuckDuckGo service on failure.
	if plan.Fallback == "auto" {
		plan.Fallback = DuckDuckGo
		if plan.Primary == DuckDuckGo {
			plan.Fallback = "none"
			if l.searchEndpoint == defaultSearchEndpoint {
				plan.Fallback = lite
			}
		}
	}
	result, err := l.searchOnce(ctx, args, spec, plan.Primary, plan.SearxURL, key)
	if ctx.Err() != nil {
		return ToolResult{}, classifyNetError(ctx, ctx.Err(), "", "")
	}
	var ae *apperr.Error
	if plan.Fallback == "none" || (err == nil && len(result.Sources) > 0) || (errors.As(err, &ae) && ae.Code == apperr.CodeToolDenied) {
		return result, err
	}
	return l.searchOnce(ctx, args, spec, plan.Fallback, plan.SearxURL, key)
}

func (l *LiveWebExecutor) searchOnce(ctx context.Context, args webSearchArgs, spec ToolSpec, engine, instance string, key SearchKeyFunc) (ToolResult, error) {
	if err := ctx.Err(); err != nil {
		return ToolResult{}, classifyNetError(ctx, err, "", "")
	}
	method, endpoint := http.MethodGet, l.searchEndpoint
	params := url.Values{"q": {args.Query}}
	var body io.Reader
	switch engine {
	case lite:
		endpoint = "https://lite.duckduckgo.com/lite/"
	case Bing:
		endpoint = "https://www.bing.com/search"
		params.Set("format", "rss")
	case Brave:
		endpoint = "https://api.search.brave.com/res/v1/web/search"
		params.Set("count", strconv.Itoa(args.Limit))
		params.Set("text_decorations", "false")
	case Tavily:
		method, endpoint = http.MethodPost, "https://api.tavily.com/search"
		raw, _ := json.Marshal(map[string]any{"query": args.Query, "max_results": args.Limit, "search_depth": "basic"})
		body = bytes.NewReader(raw)
	case SearxNG:
		endpoint = instance
		params.Set("format", "json")
	case DuckDuckGo:
	default:
		return ToolResult{}, apperr.New(apperr.CodeToolDenied, "search.invalid_settings")
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil || req.URL.User != nil || req.URL.Hostname() == "" || (req.URL.Scheme != "https" && req.URL.Scheme != "http") {
		return ToolResult{}, apperr.New(apperr.CodeToolDenied, "tools.invalid_url")
	}
	if method == http.MethodGet {
		q := req.URL.Query()
		for k, v := range params {
			q.Set(k, v[0])
		}
		req.URL.RawQuery = q.Encode()
	}
	req.Header.Set("User-Agent", "Kipivo/0.1")
	if engine == Brave || engine == Tavily {
		missing := apperr.New(apperr.CodeInvalidCredentials, "search.key_unavailable")
		if key == nil {
			return ToolResult{}, missing
		}
		secret, err := key(ctx, engine)
		if err != nil || secret == "" || strings.ContainsAny(secret, "\r\n") {
			return ToolResult{}, missing
		}
		if engine == Brave {
			req.Header.Set("X-Subscription-Token", secret)
		} else {
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+secret)
		}
	}
	client := *l.clientFor(spec)
	if engine == Bing {
		req.Header.Set("Accept", "application/rss+xml, application/xml")
		// Bing may select a regional host. Retain the bounded client's
		// per-hop validation and never forward a query to another service.
		validate := client.CheckRedirect
		client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
			host := strings.ToLower(next.URL.Hostname())
			if next.URL.Scheme != "https" || next.URL.User != nil || next.URL.Port() != "" ||
				(host != "bing.com" && !strings.HasSuffix(host, ".bing.com")) || len(via) > 3 {
				return http.ErrUseLastResponse
			}
			if validate != nil {
				return validate(next, via)
			}
			return nil
		}
	} else if engine != DuckDuckGo && engine != lite {
		req.Header.Set("Accept", "application/json")
		// Never forward authentication headers or a POST body across redirects.
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	}
	resp, err := client.Do(req)
	if err != nil {
		return ToolResult{}, classifyNetError(ctx, err, "tools.search_offline", "tools.search_failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return ToolResult{}, apperr.New(apperr.CodeProviderUnavailable, "tools.search_http_error")
	}
	const maxResponse = 1 << 20
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil || len(raw) > maxResponse {
		return ToolResult{}, apperr.New(apperr.CodeProviderUnavailable, "tools.search_read_failed")
	}
	var sources []SourceRef
	if engine == DuckDuckGo || engine == lite {
		sources = parseSearchResults(string(raw), args.Limit, l.lookupIP)
	} else {
		sources, err = l.structuredResults(raw, engine, args.Limit)
		if err != nil {
			return ToolResult{}, err
		}
	}
	if len(sources) == 0 {
		return ToolResult{Content: "No public web results found."}, nil
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, "Search results (%s):", engine)
	for i := range sources {
		src := &sources[i]
		src.Title, _, _ = storage.TruncateUTF8(src.Title, 512)
		fmt.Fprintf(&sb, "\n- %s (%s)", src.Title, src.URL)
		if src.Snippet != "" {
			fmt.Fprintf(&sb, "\n  %s", src.Snippet)
		}
	}
	size := spec.MaxOutputBytes
	if size <= 0 {
		size = 32 << 10
	}
	content, _, _ := storage.TruncateUTF8(sb.String(), size)
	return ToolResult{Content: content, Sources: sources}, nil
}

type searchHit struct {
	Title       string `xml:"title"`
	URL         string `xml:"link"`
	Description string `xml:"description"`
	Content     string
}

func (l *LiveWebExecutor) structuredResults(raw []byte, engine string, limit int) ([]SourceRef, error) {
	unreadable := apperr.New(apperr.CodeProviderUnavailable, "tools.search_read_failed")
	var hits []searchHit
	if engine == Bing {
		var feed struct {
			XMLName xml.Name `xml:"rss"`
			Channel *struct {
				Items []searchHit `xml:"item"`
			} `xml:"channel"`
		}
		if xml.Unmarshal(raw, &feed) != nil || feed.Channel == nil {
			return nil, unreadable
		}
		hits = feed.Channel.Items
	} else {
		var payload struct {
			Results []searchHit
			Web     struct{ Results []searchHit }
		}
		if json.Unmarshal(raw, &payload) != nil {
			return nil, unreadable
		}
		hits = payload.Results
		if engine == Brave {
			hits = payload.Web.Results
		}
		if hits == nil {
			return nil, unreadable
		}
	}
	seen := map[string]bool{}
	var out []SourceRef
	for _, h := range hits {
		u, err := ValidatePublicHTTPURL(h.URL, l.lookupIP)
		if err != nil || len(h.URL) > 2048 || seen[u.String()] {
			continue
		}
		seen[u.String()] = true
		title := strings.TrimSpace(html.UnescapeString(stripHTML(h.Title)))
		if title == "" {
			title = u.Host
		}
		snippet := h.Content
		if engine == Brave || engine == Bing {
			snippet = h.Description
		}
		snippet, _, _ = storage.TruncateUTF8(strings.TrimSpace(html.UnescapeString(stripHTML(snippet))), 768)
		out = append(out, SourceRef{ID: "src-" + strconv.Itoa(len(out)+1), URL: u.String(), Title: title, Snippet: snippet})
		if len(out) == limit {
			break
		}
	}
	return out, nil
}

var liteLink = regexp.MustCompile(`(?is)<a[^>]+href=['"]([^'"]+)['"][^>]+class=['"][^'"]*result-link[^'"]*['"][^>]*>(.*?)</a>`)
