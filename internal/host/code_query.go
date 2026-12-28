package host

import (
	"context"
	"fmt"
	"strings"
	"unicode"
)

const codePageBytes = 64 << 10

// CodeQuery is the public read-only contract. Scopes and implicit hints are
// supplied by the client, never chosen by a model or a remote session.
type CodeQuery struct {
	Operation  string
	Query      string
	Path       string
	Offset     int
	MaxBytes   int
	Regex      bool
	IgnoreCase bool
}

type CodeLocation struct {
	Path   string `json:"path"`
	Line   int    `json:"line,omitempty"`
	End    int    `json:"end,omitempty"`
	Kind   string `json:"kind"`
	Name   string `json:"name,omitempty"`
	Caller string `json:"caller,omitempty"`
	Text   string `json:"text,omitempty"`
}

type CodeResult struct {
	Locations []CodeLocation `json:"locations"`
	Next      int            `json:"next,omitempty"`
	Limited   bool           `json:"limited"`
}

func (q CodeQuery) byteLimit() int {
	if q.Operation != "project_context" {
		return codePageBytes
	}
	if q.MaxBytes == 0 {
		return defaultCodeBytes
	}
	return q.MaxBytes
}

// Code also works without a configured model or an active agent session.
func (h *Host) Code(ctx context.Context, revision int, q CodeQuery) (CodeResult, error) {
	return readProject(h, revision, func(folder identity) (CodeResult, error) {
		return (job{runtime: h.runtime, folder: folder}).code(ctx, q)
	})
}

func searchMode(regex, ignoreCase bool) string {
	mode := "literal"
	if regex {
		mode = "regex"
	}
	if ignoreCase {
		mode += "-i"
	}
	return mode
}

func (j job) code(ctx context.Context, q CodeQuery) (CodeResult, error) {
	a := analysisQuery{Query: q.Query, Path: q.Path, Offset: q.Offset, Budget: q.MaxBytes}
	if q.Operation != "search" && (q.Regex || q.IgnoreCase) {
		return CodeResult{}, errInvalid
	}
	limit := q.byteLimit()
	switch q.Operation {
	case "files":
		a.Scope = "project"
	case "search":
		a.Scope, a.Mode = "agent", searchMode(q.Regex, q.IgnoreCase)
	case "project_context":
		if a.Path == "" {
			a.Path = j.contextPath
		}
		a.Terms = j.contextTerms
		a.Budget = limit
	}
	page, err := j.analyze(ctx, q.Operation, a)
	if err != nil {
		return CodeResult{}, err
	}
	return j.codePage(ctx, q, page, limit)
}

// A batch shares index metadata, never verified source text. Reopen the
// current file in this client for every page, including repeated queries.
func (j job) codePage(ctx context.Context, q CodeQuery, page analysisPage, limit int) (CodeResult, error) {
	result := CodeResult{Locations: []CodeLocation{}, Limited: page.Limited}
	var files map[string]FileEntry
	if q.Operation == "files" {
		var err error
		files, err = j.checkedFiles(ctx, page.Hits)
		if err != nil {
			return CodeResult{}, err
		}
	}
	var source sourceLines
	for i, hit := range page.Hits {
		if err := ctx.Err(); err != nil {
			return CodeResult{}, err
		}
		loc := CodeLocation{Path: hit.Path, Line: hit.Line, End: hit.End, Kind: hit.Kind, Name: hit.Name, Caller: hit.Caller}
		if q.Operation == "files" {
			if file, ok := files[hit.Path]; !ok || file.Directory {
				result.Limited = true
				continue
			}
		} else {
			if !source.verified(j.folder, hit, maxAgentSource) {
				result.Limited = true
				continue
			}
			if q.Operation == "project_context" {
				loc.Text = strings.Join(source.lines[hit.Line-1:hit.End], "\n")
			} else {
				line := source.lines[hit.Line-1]
				pos := hit.Column
				if hit.Name != "" {
					pos = strings.Index(line, hit.Name)
				}
				loc.Text = searchExcerpt(line, max(0, pos), 64, 400)
			}
			loc.Text = cleanSnippet(loc.Text)
		}
		size := len(loc.render())
		if size > limit {
			if q.Operation == "project_context" {
				result.Limited = true
				continue
			}
			result.Next = q.Offset + i
			return result, nil
		}
		result.Locations = append(result.Locations, loc)
		limit -= size
	}
	if page.More {
		result.Next = q.Offset + len(page.Hits)
		if result.Next >= maxListing {
			result.Next = 0
			result.Limited = true
		}
	}
	return result, nil
}

func cleanSnippet(s string) string {
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return -1
		}
		return r
	}, s)
}

func (c CodeLocation) render() string {
	path := cleanSnippet(c.Path)
	switch c.Kind {
	case "file":
		return path + "\n"
	case "current", "symbol", "dependency", "filename", "changed":
		return fmt.Sprintf("%s:%d-%d [%s]\n%s\n", path, c.Line, c.End, c.Kind, c.Text)
	}
	label := c.Kind
	if c.Name != "" {
		label += " " + c.Name
	}
	if c.Caller != "" {
		label += " in " + c.Caller
	}
	return fmt.Sprintf("%s:%d [%s] %s\n", path, c.Line, cleanSnippet(label), c.Text)
}

// Text renders complete verified records. For project_context the source and
// headings share one budget. JSON envelope bytes are not part of this limit.
func (r CodeResult) Text() string {
	var b strings.Builder
	for _, loc := range r.Locations {
		b.WriteString(loc.render())
	}
	return b.String()
}

func (t *tools) runCode(ctx context.Context, q CodeQuery) (string, []byte) {
	result, err := t.job.code(ctx, q)
	if ctx.Err() != nil {
		return "cancelled", nil
	}
	if err == errInvalid {
		return "invalid", nil
	}
	if err != nil {
		return "failed", nil
	}
	return "ok", []byte(result.toolText(q.byteLimit()))
}

func (r CodeResult) toolText(limit int) string {
	text := r.Text()
	if r.Next > 0 {
		text += fmt.Sprintf("[next offset: %d]\n", r.Next)
	}
	const omitted = "[truncated]\n"
	if r.Limited && len(text)+len(omitted) <= limit {
		text += omitted
	}
	if text == "" {
		text = "No matches."
	}
	return text
}
