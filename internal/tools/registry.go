// Package tools defines the typed tool registry, argument validation, and
// SSRF-safe destination checks for built-in research tools (docs/permissions.md).
package tools

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sort"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
)

// Capability identifies a permissioned action class checked by the policy engine.
type Capability string

const (
	CapWebSearch    Capability = "web_search"
	CapFetchContent Capability = "fetch_content"
)

// RiskLevel classifies the default approval posture of a tool.
type RiskLevel string

const (
	RiskNetworkRead RiskLevel = "network_read"
)

// ValidatedCall is a canonicalized, policy-ready tool invocation.
type ValidatedCall struct {
	CallID         string     `json:"-"`
	ToolName       string     `json:"toolName"`
	Capability     Capability `json:"capability"`
	ArgumentDigest string     `json:"argumentDigest"`
	DisplaySummary string     `json:"displaySummary"`
	Destination    string     `json:"destination,omitempty"`
	CanonicalJSON  []byte     `json:"-"`
}

// ToolSpec describes a registered tool's contract, limits, and validator.
type ToolSpec struct {
	Dispatch       func(context.Context, ValidatedCall) (ToolResult, error)
	Name           string
	Description    string
	SchemaJSON     []byte
	Capability     Capability
	Risk           RiskLevel
	Timeout        time.Duration
	MaxOutputBytes int
	Validate       func(argsJSON []byte) (ValidatedCall, error)
}

// Registry maps tool names to their validated specifications. Unknown tools fail closed.
type Registry struct {
	specs map[string]ToolSpec
}

type webSearchArgs struct {
	Query string `json:"query"`
	Limit int    `json:"limit,omitempty"`
}

type fetchContentArgs struct {
	URL string `json:"url"`
}

// NewDefaultRegistry constructs the Phase 2 built-in web research tool registry.
func NewDefaultRegistry(lookupIP IPLookupFunc) *Registry {
	r := &Registry{specs: make(map[string]ToolSpec, 2)}

	r.specs["web_search"] = ToolSpec{
		Name:           "web_search",
		Description:    "Search the public web for up-to-date information and return matching sources.",
		SchemaJSON:     []byte(`{"type":"object","properties":{"query":{"type":"string","description":"Search query string"},"limit":{"type":"integer","minimum":1,"maximum":10}},"required":["query"]}`),
		Capability:     CapWebSearch,
		Risk:           RiskNetworkRead,
		Timeout:        10 * time.Second,
		MaxOutputBytes: 32 * 1024,
		Validate: func(argsJSON []byte) (ValidatedCall, error) {
			var args webSearchArgs
			if err := json.Unmarshal(argsJSON, &args); err != nil {
				return ValidatedCall{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.invalid_arguments")
			}
			query := strings.TrimSpace(args.Query)
			if query == "" || len(query) > 500 {
				return ValidatedCall{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.invalid_search_query")
			}
			limit := args.Limit
			if limit <= 0 {
				limit = 5
			}
			if limit > 10 {
				limit = 10
			}
			canonical, _ := json.Marshal(webSearchArgs{Query: query, Limit: limit})
			return ValidatedCall{
				ToolName:       "web_search",
				Capability:     CapWebSearch,
				ArgumentDigest: digestBytes(canonical),
				DisplaySummary: query,
				CanonicalJSON:  canonical,
			}, nil
		},
	}

	r.specs["fetch_content"] = ToolSpec{
		Name:           "fetch_content",
		Description:    "Fetch and extract bounded plain text from one public HTTP(S) web page.",
		SchemaJSON:     []byte(`{"type":"object","properties":{"url":{"type":"string","description":"Public http or https URL to fetch"}},"required":["url"]}`),
		Capability:     CapFetchContent,
		Risk:           RiskNetworkRead,
		Timeout:        15 * time.Second,
		MaxOutputBytes: 64 * 1024,
		Validate: func(argsJSON []byte) (ValidatedCall, error) {
			var args fetchContentArgs
			if err := json.Unmarshal(argsJSON, &args); err != nil {
				return ValidatedCall{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.invalid_arguments")
			}
			parsed, err := ValidatePublicHTTPURL(args.URL, lookupIP)
			if err != nil {
				return ValidatedCall{}, err
			}
			cleanURL := parsed.String()
			canonical, _ := json.Marshal(fetchContentArgs{URL: cleanURL})
			return ValidatedCall{
				ToolName:       "fetch_content",
				Capability:     CapFetchContent,
				ArgumentDigest: digestBytes(canonical),
				DisplaySummary: cleanURL,
				Destination:    parsed.Host,
				CanonicalJSON:  canonical,
			}, nil
		},
	}

	return r
}

// Get returns a registered tool specification by name.
func (r *Registry) Get(name string) (ToolSpec, bool) {
	spec, ok := r.specs[strings.TrimSpace(name)]
	return spec, ok
}

// With creates a run-local registry without mutating shared built-ins.
func (r *Registry) With(extra []ToolSpec) *Registry {
	if len(extra) == 0 {
		return r
	}
	next := &Registry{specs: make(map[string]ToolSpec, len(r.specs)+len(extra))}
	for k, v := range r.specs {
		next.specs[k] = v
	}
	for _, s := range extra {
		next.specs[s.Name] = s
	}
	return next
}

// Definitions returns deterministic provider tool definitions for all registered tools.
func (r *Registry) Definitions() []provider.ToolDefinition {
	names := make([]string, 0, len(r.specs))
	for name := range r.specs {
		names = append(names, name)
	}
	sort.Strings(names)
	defs := make([]provider.ToolDefinition, 0, len(names))
	for _, name := range names {
		spec := r.specs[name]
		defs = append(defs, provider.ToolDefinition{
			Name:        spec.Name,
			Description: spec.Description,
			SchemaJSON:  spec.SchemaJSON,
		})
	}
	return defs
}

// ValidateProposal validates a complete tool call proposal and fails closed on
// unknown tools, malformed JSON, or disallowed destinations.
func (r *Registry) ValidateProposal(toolName string, argsJSON []byte) (ValidatedCall, ToolSpec, error) {
	spec, ok := r.Get(toolName)
	if !ok {
		return ValidatedCall{}, ToolSpec{}, apperr.New(apperr.CodeUnsupportedCapability, "tools.unknown_tool")
	}
	call, err := spec.Validate(argsJSON)
	if err != nil {
		return ValidatedCall{}, ToolSpec{}, err
	}
	return call, spec, nil
}

func digestBytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
