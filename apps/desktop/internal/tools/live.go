package tools

import (
	"context"
	"encoding/json"
	"errors"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/storage"
)

const defaultSearchEndpoint = "https://html.duckduckgo.com/html/"

var (
	reTitleTag = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reDDGLink  = regexp.MustCompile(`(?is)<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>(.*?)</a>`)
	reGenericA = regexp.MustCompile(`(?is)<a[^>]+href="(https?://[^"]+)"[^>]*>(.*?)</a>`)
)

// LiveWebExecutor executes real public web_search and fetch_content calls through
// SSRF-guarded bounded HTTP clients, distinguishing offline, blocked, failed, and empty outcomes.
type LiveWebExecutor struct {
	searchEndpoint string
	lookupIP       IPLookupFunc
	httpClient     *http.Client // optional override for controlled transport tests
}

var _ Executor = (*LiveWebExecutor)(nil)

// NewLiveWebExecutor creates a real SSRF-protected web research executor.
func NewLiveWebExecutor(searchEndpoint string, lookupIP IPLookupFunc) *LiveWebExecutor {
	ep := strings.TrimSpace(searchEndpoint)
	if ep == "" {
		ep = defaultSearchEndpoint
	}
	return &LiveWebExecutor{
		searchEndpoint: ep,
		lookupIP:       lookupIP,
	}
}

func (l *LiveWebExecutor) clientFor(spec ToolSpec) *http.Client {
	if l.httpClient != nil {
		return l.httpClient
	}
	return NewBoundedWebClient(spec.Timeout, 3, l.lookupIP)
}

func (l *LiveWebExecutor) Execute(ctx context.Context, call ValidatedCall, spec ToolSpec) (ToolResult, error) {
	if ctx.Err() != nil {
		return ToolResult{}, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}
	switch call.ToolName {
	case "web_search":
		return l.executeSearch(ctx, call, spec)
	case "fetch_content":
		return l.executeFetch(ctx, call, spec)
	default:
		return ToolResult{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.unknown_tool")
	}
}

func (l *LiveWebExecutor) executeSearch(ctx context.Context, call ValidatedCall, spec ToolSpec) (ToolResult, error) {
	var args webSearchArgs
	if err := json.Unmarshal(call.CanonicalJSON, &args); err != nil {
		return ToolResult{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.invalid_arguments")
	}
	u, err := url.Parse(l.searchEndpoint)
	if err != nil {
		return ToolResult{}, apperr.New(apperr.CodeToolDenied, "tools.invalid_url")
	}
	q := u.Query()
	q.Set("q", args.Query)
	u.RawQuery = q.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return ToolResult{}, apperr.New(apperr.CodeToolDenied, "tools.invalid_url")
	}
	req.Header.Set("User-Agent", "Kipivo/0.1")

	resp, err := l.clientFor(spec).Do(req)
	if err != nil {
		return ToolResult{}, classifyNetError(ctx, err, "tools.search_offline", "tools.search_failed")
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return ToolResult{}, apperr.New(apperr.CodeProviderUnavailable, "tools.search_http_error")
	}

	maxBytes := spec.MaxOutputBytes
	if maxBytes <= 0 {
		maxBytes = 32 * 1024
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, int64(maxBytes)*4))
	if err != nil {
		return ToolResult{}, apperr.New(apperr.CodeProviderUnavailable, "tools.search_read_failed")
	}

	sources := parseSearchResults(string(raw), args.Limit, l.lookupIP)
	if len(sources) == 0 {
		return ToolResult{
			Content: "No public web results found.",
			Sources: nil,
		}, nil
	}

	var sb strings.Builder
	sb.WriteString("Search results:")
	for _, src := range sources {
		sb.WriteString("\n- ")
		sb.WriteString(src.Title)
		sb.WriteString(" (")
		sb.WriteString(src.URL)
		sb.WriteString(")")
	}
	content, _, _ := storage.TruncateUTF8(sb.String(), maxBytes)
	return ToolResult{
		Content: content,
		Sources: sources,
	}, nil
}

func (l *LiveWebExecutor) executeFetch(ctx context.Context, call ValidatedCall, spec ToolSpec) (ToolResult, error) {
	var args fetchContentArgs
	if err := json.Unmarshal(call.CanonicalJSON, &args); err != nil {
		return ToolResult{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.invalid_arguments")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, args.URL, nil)
	if err != nil {
		return ToolResult{}, apperr.New(apperr.CodeToolDenied, "tools.invalid_url")
	}
	req.Header.Set("User-Agent", "Kipivo/0.1")

	resp, err := l.clientFor(spec).Do(req)
	if err != nil {
		return ToolResult{}, classifyNetError(ctx, err, "tools.fetch_offline", "tools.fetch_failed")
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return ToolResult{}, apperr.New(apperr.CodeProviderUnavailable, "tools.fetch_http_error")
	}

	maxBytes := spec.MaxOutputBytes
	if maxBytes <= 0 {
		maxBytes = 64 * 1024
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, int64(maxBytes)))
	if err != nil {
		return ToolResult{}, apperr.New(apperr.CodeProviderUnavailable, "tools.fetch_read_failed")
	}

	rawStr := strings.ToValidUTF8(string(raw), "")
	title := call.Destination
	if m := reTitleTag.FindStringSubmatch(rawStr); len(m) == 2 {
		if cleanedTitle := strings.TrimSpace(html.UnescapeString(stripHTML(m[1]))); cleanedTitle != "" {
			title = cleanedTitle
		}
	}

	cleaned := strings.TrimSpace(html.UnescapeString(stripHTML(rawStr)))
	if cleaned == "" {
		cleaned = "Fetched page contained no readable text."
	}
	cleaned, _, _ = storage.TruncateUTF8(cleaned, maxBytes)

	finalURL := args.URL
	if resp.Request != nil && resp.Request.URL != nil {
		finalURL = resp.Request.URL.String()
	}

	return ToolResult{
		Content: cleaned,
		Sources: []SourceRef{
			{
				ID:    "src-fetch-1",
				Title: title,
				URL:   finalURL,
			},
		},
	}, nil
}

func parseSearchResults(body string, limit int, lookupIP IPLookupFunc) []SourceRef {
	if limit <= 0 {
		limit = 5
	}
	matches := reDDGLink.FindAllStringSubmatch(body, limit*2)
	if len(matches) == 0 {
		matches = reGenericA.FindAllStringSubmatch(body, limit*2)
	}
	out := make([]SourceRef, 0, limit)
	seen := make(map[string]struct{})
	for _, m := range matches {
		if len(out) >= limit {
			break
		}
		rawHref := html.UnescapeString(strings.TrimSpace(m[1]))
		rawHref = unwrapDDGRedirect(rawHref)
		parsed, err := ValidatePublicHTTPURL(rawHref, lookupIP)
		if err != nil {
			continue
		}
		cleanURL := parsed.String()
		if _, dup := seen[cleanURL]; dup {
			continue
		}
		seen[cleanURL] = struct{}{}
		title := strings.TrimSpace(html.UnescapeString(stripHTML(m[2])))
		if title == "" {
			title = parsed.Host
		}
		out = append(out, SourceRef{
			ID:    "src-" + strconv.Itoa(len(out)+1),
			Title: title,
			URL:   cleanURL,
		})
	}
	return out
}

func unwrapDDGRedirect(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	if uddg := u.Query().Get("uddg"); uddg != "" {
		return uddg
	}
	return raw
}

func classifyNetError(ctx context.Context, err error, offlineKey, failKey string) error {
	if ctx.Err() != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return apperr.New(apperr.CodeProviderTimeout, "tools.timeout")
		}
		return apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}
	var appErr *apperr.Error
	if errors.As(err, &appErr) {
		return appErr
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return apperr.New(apperr.CodeProviderTimeout, "tools.timeout")
	}
	var dnsErr *net.DNSError
	var opErr *net.OpError
	if errors.As(err, &dnsErr) || errors.As(err, &opErr) {
		e := apperr.New(apperr.CodeProviderUnavailable, offlineKey)
		e.Cause = err
		return e
	}
	e := apperr.New(apperr.CodeProviderUnavailable, failKey)
	e.Cause = err
	return e
}
