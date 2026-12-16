package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"

	"kipivo.local/kipivo/internal/apperr"
)

// SourceRef identifies one web source returned by a research tool.
type SourceRef struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	URL     string `json:"url"`
	Snippet string `json:"-"`
}

// ToolResult is the bounded output returned by a controlled tool execution.
type ToolResult struct {
	SkillActivation string      `json:"-"` // Set by trusted local readers only.
	Content         string      `json:"content"`
	Sources         []SourceRef `json:"sources,omitempty"`
}

// Executor runs a single validated, policy-approved tool call.
type Executor interface {
	Execute(ctx context.Context, call ValidatedCall, spec ToolSpec) (ToolResult, error)
}

type providerIDContextKey struct{}

// WithProviderID attaches the run's provider identifier to ctx for executor routing.
func WithProviderID(ctx context.Context, providerID string) context.Context {
	return context.WithValue(ctx, providerIDContextKey{}, providerID)
}

// ProviderIDFromContext returns the provider identifier attached via WithProviderID.
func ProviderIDFromContext(ctx context.Context) string {
	v, _ := ctx.Value(providerIDContextKey{}).(string)
	return v
}

// ProviderScopedExecutor keeps deterministic fixture results inside explicitly selected
// fixture runs and fails closed for configured providers until a live executor is attached.
type ProviderScopedExecutor struct {
	FixtureProviderID string
	Fixture           Executor
	Live              Executor
}

var _ Executor = (*ProviderScopedExecutor)(nil)

func (p *ProviderScopedExecutor) Execute(ctx context.Context, call ValidatedCall, spec ToolSpec) (ToolResult, error) {
	pid := ProviderIDFromContext(ctx)
	if pid != "" && pid == p.FixtureProviderID {
		if p.Fixture == nil {
			return ToolResult{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.fixture_unavailable")
		}
		return p.Fixture.Execute(ctx, call, spec)
	}
	if p.Live == nil {
		return ToolResult{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.live_executor_unavailable")
	}
	return p.Live.Execute(ctx, call, spec)
}

// FixtureWebExecutor is a deterministic, offline-safe research tool executor
// that also records dispatch counts for permission and approval verification.
type FixtureWebExecutor struct {
	mu         sync.Mutex
	totalCount int64
	byTool     map[string]int64
	byDigest   map[string]int64
	onExecute  func(ctx context.Context, call ValidatedCall) error
}

var _ Executor = (*FixtureWebExecutor)(nil)

// NewFixtureWebExecutor creates an offline-safe deterministic web tool executor.
func NewFixtureWebExecutor() *FixtureWebExecutor {
	return &FixtureWebExecutor{
		byTool:   make(map[string]int64),
		byDigest: make(map[string]int64),
	}
}

// SetOnExecute installs an optional hook invoked immediately before a dispatch completes.
func (f *FixtureWebExecutor) SetOnExecute(fn func(ctx context.Context, call ValidatedCall) error) {
	f.mu.Lock()
	f.onExecute = fn
	f.mu.Unlock()
}

// TotalDispatches returns the total number of executed tool calls.
func (f *FixtureWebExecutor) TotalDispatches() int64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.totalCount
}

// DispatchCount returns the number of executions for a specific tool name.
func (f *FixtureWebExecutor) DispatchCount(toolName string) int64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.byTool[toolName]
}

// Execute runs a deterministic offline simulation of web_search or fetch_content.
func (f *FixtureWebExecutor) Execute(ctx context.Context, call ValidatedCall, spec ToolSpec) (ToolResult, error) {
	if ctx.Err() != nil {
		return ToolResult{}, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}

	f.mu.Lock()
	f.totalCount++
	f.byTool[call.ToolName]++
	f.byDigest[call.ArgumentDigest]++
	hook := f.onExecute
	f.mu.Unlock()

	if hook != nil {
		if err := hook(ctx, call); err != nil {
			return ToolResult{}, err
		}
	}

	var res ToolResult
	switch call.ToolName {
	case "web_search":
		var args webSearchArgs
		_ = json.Unmarshal(call.CanonicalJSON, &args)
		res = ToolResult{
			Content: fmt.Sprintf("Search summary for %q: found 1 deterministic reference.", args.Query),
			Sources: []SourceRef{
				{
					ID:    "src-1",
					Title: "Reference: " + args.Query,
					URL:   "https://example.com/research?q=" + strings.ReplaceAll(args.Query, " ", "+"),
				},
			},
		}
	case "fetch_content":
		var args fetchContentArgs
		_ = json.Unmarshal(call.CanonicalJSON, &args)
		res = ToolResult{
			Content: fmt.Sprintf("Fetched bounded excerpt from %s.", args.URL),
			Sources: []SourceRef{
				{
					ID:    "src-fetch-1",
					Title: call.Destination,
					URL:   args.URL,
				},
			},
		}
	default:
		return ToolResult{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.unknown_tool")
	}

	if spec.MaxOutputBytes > 0 && len(res.Content) > spec.MaxOutputBytes {
		res.Content = res.Content[:spec.MaxOutputBytes]
	}
	return res, nil
}

var (
	reScript = regexp.MustCompile(`(?is)<script[^>]*>.*?</script>`)
	reStyle  = regexp.MustCompile(`(?is)<style[^>]*>.*?</style>`)
	reTags   = regexp.MustCompile(`(?s)<[^>]+>`)
	reSpaces = regexp.MustCompile(`\s+`)
)

// BoundedHTTPFetcher fetches public web pages using NewBoundedWebClient and strips HTML
// while enforcing spec.MaxOutputBytes.
type BoundedHTTPFetcher struct {
	lookupIP IPLookupFunc
}

var _ Executor = (*BoundedHTTPFetcher)(nil)

// NewBoundedHTTPFetcher creates a live SSRF-protected page fetcher.
func NewBoundedHTTPFetcher(lookupIP IPLookupFunc) *BoundedHTTPFetcher {
	return &BoundedHTTPFetcher{lookupIP: lookupIP}
}

// Execute fetches a validated public HTTP(S) URL for fetch_content.
func (b *BoundedHTTPFetcher) Execute(ctx context.Context, call ValidatedCall, spec ToolSpec) (ToolResult, error) {
	if call.ToolName != "fetch_content" {
		return ToolResult{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.unsupported_executor")
	}
	var args fetchContentArgs
	if err := json.Unmarshal(call.CanonicalJSON, &args); err != nil {
		return ToolResult{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.invalid_arguments")
	}

	client := NewBoundedWebClient(spec.Timeout, 3, b.lookupIP)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, args.URL, nil)
	if err != nil {
		return ToolResult{}, apperr.New(apperr.CodeToolDenied, "tools.invalid_url")
	}
	req.Header.Set("User-Agent", "Kipivo/0.1")

	resp, err := client.Do(req)
	if err != nil {
		var appErr *apperr.Error
		if isAppErr(err, &appErr) {
			return ToolResult{}, appErr
		}
		e := apperr.New(apperr.CodeProviderUnavailable, "tools.fetch_failed")
		e.Cause = err
		return ToolResult{}, e
	}
	defer resp.Body.Close()

	maxBytes := spec.MaxOutputBytes
	if maxBytes <= 0 {
		maxBytes = 64 * 1024
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, int64(maxBytes)))
	if err != nil {
		e := apperr.New(apperr.CodeProviderUnavailable, "tools.fetch_read_failed")
		e.Cause = err
		return ToolResult{}, e
	}

	cleaned := stripHTML(string(raw))
	if len(cleaned) > maxBytes {
		cleaned = cleaned[:maxBytes]
	}

	return ToolResult{
		Content: cleaned,
		Sources: []SourceRef{
			{
				ID:    "src-fetch-1",
				Title: call.Destination,
				URL:   args.URL,
			},
		},
	}, nil
}

func stripHTML(in string) string {
	s := reScript.ReplaceAllString(in, " ")
	s = reStyle.ReplaceAllString(s, " ")
	s = reTags.ReplaceAllString(s, " ")
	s = reSpaces.ReplaceAllString(s, " ")
	return strings.TrimSpace(s)
}

func isAppErr(err error, target **apperr.Error) bool {
	if ae, ok := err.(*apperr.Error); ok {
		*target = ae
		return true
	}
	return false
}
