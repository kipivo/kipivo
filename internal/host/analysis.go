package host

import (
	"context"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	maxAnalysisFrame = 16 << 10
	maxAgentSource   = 1 << 20
	defaultCodeBytes = 6144
)

// The shared reader accepts a closed set of inputs and returns coordinates.
// Paths, file contents and versions are rechecked in the initiating client.
type analysisQuery struct {
	Query  string   `json:"query,omitempty"`
	Mode   string   `json:"mode,omitempty"`
	Scope  string   `json:"scope,omitempty"`
	Path   string   `json:"path,omitempty"`
	Offset int      `json:"offset,omitempty"`
	Cursor string   `json:"cursor,omitempty"`
	Terms  []string `json:"terms,omitempty"`
	Budget int      `json:"budget,omitempty"`
}

type analysisHit struct {
	Path   string `json:"path"`
	Line   int    `json:"line"`
	Column int    `json:"column,omitempty"`
	End    int    `json:"end"`
	Kind   string `json:"kind"`
	Name   string `json:"name,omitempty"`
	Caller string `json:"caller,omitempty"`
	Digest string `json:"digest,omitempty"`
}

type analysisPage struct {
	Hits    []analysisHit `json:"hits"`
	Limited bool          `json:"limited"`
	More    bool          `json:"more"`
}

var lookupOperations = []string{"find_symbol", "find_definition", "find_references", "find_callers", "find_imports"}

func isLookup(op string) bool { return slices.Contains(lookupOperations, op) }

func isAnalysis(op string) bool {
	return isLookup(op) || op == "files" || op == "search" || op == "project_context" || op == batchLookup || op == searchMany || op == listDirectory || op == recentFiles
}

func (a analysisQuery) valid(op string) bool {
	if a.Offset < 0 || a.Offset >= maxListing || !utf8.ValidString(a.Query) ||
		len(a.Query) > 2048 || strings.ContainsAny(a.Query, "\x00\r\n\x1e") || a.Path != "" && !visibleFileName(a.Path) {
		return false
	}
	if op != "project_context" && (a.Budget != 0 || len(a.Terms) > 0) {
		return false
	}
	if !validPageCursor(op == listDirectory || op == recentFiles, a.Offset, a.Cursor) {
		return false
	}
	if op == "search" || op == "files" {
		if a.Path != "" || a.Scope != "project" && a.Scope != "agent" && a.Scope != "visible" {
			return false
		}
		if op == "files" {
			return a.Mode == ""
		}
		switch a.Mode {
		case "literal", "literal-i", "regex", "regex-i":
			return a.Query != ""
		}
		return false
	}
	if a.Mode != "" || a.Scope != "" {
		return false
	}
	if op == listDirectory || op == recentFiles {
		return a.Query == "" && (op == listDirectory || a.Path == "")
	}
	if op == "project_context" {
		if a.Budget < 512 || a.Budget > 12288 || a.Offset != 0 || len(a.Terms) > 24 {
			return false
		}
		for _, term := range a.Terms {
			if len(term) == 0 || len(term) > 96 || !utf8.ValidString(term) || strings.ContainsAny(term, "\x00\n\r\t") {
				return false
			}
		}
		return strings.TrimSpace(a.Query) != "" || len(a.Terms) != 0 || a.Path != ""
	}
	return isLookup(op) && len(a.Query) <= 512 && (strings.TrimSpace(a.Query) != "" || op == "find_imports" && a.Path != "")
}

// All analysis calls, including the shared reader, use the same canonical
// request, operation-specific validation and byte limits.
type analysisInput interface {
	valid(op string) bool
}

func (q coreRead) validAnalysis() bool {
	if len(q.Operation)+1+len(q.Target) > maxAnalysisFrame {
		return false
	}
	var input analysisInput
	switch q.Operation {
	case batchLookup:
		input = new(lookupBatch)
	case searchMany:
		input = new(searchBatch)
	default:
		input = new(analysisQuery)
	}
	if json.Unmarshal([]byte(q.Target), input) != nil || !input.valid(q.Operation) {
		return false
	}
	// Reject ambiguous keys, unknown fields and non-canonical inputs.
	encoded, err := json.Marshal(input)
	return err == nil && string(encoded) == q.Target
}

func (j job) analysisData(ctx context.Context, op string, input analysisInput) ([]byte, error) {
	if !input.valid(op) {
		return nil, errInvalid
	}
	body, err := json.Marshal(input)
	if err != nil || len(op)+1+len(body) > maxAnalysisFrame {
		return nil, errInvalid
	}
	raw, large, err := j.runtime.readCore(ctx, j.folder, coreRead{Operation: op, Target: string(body)})
	if err != nil {
		return nil, err
	}
	if large {
		return nil, errWorker
	}
	return raw, nil
}

func (j job) analyze(ctx context.Context, op string, a analysisQuery) (analysisPage, error) {
	raw, err := j.analysisData(ctx, op, a)
	if err != nil {
		return analysisPage{}, err
	}
	var page analysisPage
	if json.Unmarshal(raw, &page) != nil || !page.valid(op, a.Path) {
		return analysisPage{}, errWorker
	}
	return page, nil
}

// Validate every group before opening any source file. One-based positions
// catch missing, reordered or duplicated replies even for identical queries.
func decodeBatchPages(data []byte, count int) ([]analysisPage, error) {
	var replies []struct {
		Position int `json:"position"`
		Page     struct {
			Hits    []analysisHit `json:"hits"`
			Limited *bool         `json:"limited"`
			More    *bool         `json:"more"`
		} `json:"page"`
	}
	if len(data) > toolLimit || jsonv2.Unmarshal(data, &replies, jsonv2.RejectUnknownMembers(true)) != nil ||
		len(replies) != count || len(replies) == 0 {
		return nil, errWorker
	}
	pages := make([]analysisPage, len(replies))
	for i, reply := range replies {
		p := reply.Page
		if reply.Position != i+1 || p.Limited == nil || p.More == nil {
			return nil, errWorker
		}
		pages[i] = analysisPage{Hits: p.Hits, Limited: *p.Limited, More: *p.More}
	}
	return pages, nil
}

func (page analysisPage) valid(op, path string) bool {
	if page.Hits == nil || len(page.Hits) > filePageSize || page.More && len(page.Hits) == 0 {
		return false
	}
	if op == "project_context" && (page.More || len(page.Hits) > 8) {
		return false
	}
	for _, h := range page.Hits {
		if !h.valid(op) || op != "project_context" && path != "" && h.Path != path {
			return false
		}
	}
	return true
}

func (h analysisHit) valid(op string) bool {
	if !visibleFileName(h.Path) || len(h.Name) > 160 || len(h.Caller) > 160 || strings.ContainsAny(h.Name+h.Caller, "\x00\t\n\r\x1e") || h.Column < 0 || h.Column > maxAgentSource || op != "search" && h.Column != 0 {
		return false
	}
	if op == "files" {
		return h.Kind == "file" && h.Line == 0 && h.End == 0 && h.Name == "" && h.Digest == ""
	}
	if len(h.Digest) != 64 || h.Line < 1 || h.Line > maxAgentSource+1 || h.End < h.Line || h.End > maxAgentSource+1 {
		return false
	}
	switch op {
	case "search":
		return h.Kind == "match" && h.Line == h.End
	case "project_context":
		switch h.Kind {
		case "current", "changed", "filename", "symbol", "dependency":
			return h.End-h.Line < 18
		}
	case "find_symbol", "find_definition":
		return h.Kind == "definition" && h.Name != ""
	case "find_references":
		return (h.Kind == "reference" || h.Kind == "call") && h.Name != ""
	case "find_callers":
		return h.Kind == "call" && h.Name != ""
	case "find_imports":
		return h.Kind == "import" && h.Name != ""
	}
	return false
}

// A request may return many lines from one file. Keep at most the current
// file, never keep its contents in the shared index or across operations.
type sourceLines struct {
	path    string
	digest  string
	lines   []string
	version string
}

func (s *sourceLines) verified(dir identity, hit analysisHit, limit int64) bool {
	if s.path != hit.Path {
		*s = sourceLines{path: hit.Path}
		root, err := openParent(dir, hit.Path)
		if err != nil {
			return false
		}
		defer root.Close()
		data, _, err := readBounded(root, hit.Path, limit)
		if err != nil || !sameParent(dir, hit.Path, root) {
			return false
		}
		s.digest = fingerprint(data)
		s.lines = strings.Split(string(data), "\n")
		if limit == maxView {
			s.version = fileVersion(dir, hit.Path, string(data))
		}
	}
	if s.digest != hit.Digest || hit.Line < 1 || hit.End < hit.Line || hit.End > len(s.lines) {
		return false
	}
	line := s.lines[hit.Line-1]
	return hit.Column >= 0 && (hit.Column == len(line) || hit.Column < len(line) && utf8.RuneStart(line[hit.Column]))
}

// File lookups and browser pages share the same client-side identity checks.
func (j job) checkedFiles(ctx context.Context, hits []analysisHit) (map[string]FileEntry, error) {
	paths := make([]string, len(hits))
	for i, hit := range hits {
		paths[i] = hit.Path
	}
	return j.checkedPaths(ctx, paths)
}
