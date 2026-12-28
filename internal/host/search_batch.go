package host

import (
	"context"
	jsonv2 "encoding/json/v2"
	"fmt"
	"strings"
)

const (
	batchSearch       = "batch_search" // Agent tool name.
	searchMany        = "search_many"  // Private reader operation.
	maxSearchPatterns = 5
	maxPatternHits    = 25
	maxBatchHits      = 80
)

type searchPattern struct {
	Pattern    string `json:"pattern"`
	Regex      bool   `json:"regex,omitempty"`
	IgnoreCase bool   `json:"ignoreCase,omitempty"`
}
type searchBatch struct {
	Queries []searchPattern `json:"queries"`
}

func (b searchBatch) valid(op string) bool {
	if op != searchMany || len(b.Queries) < 1 || len(b.Queries) > maxSearchPatterns {
		return false
	}
	for _, item := range b.Queries {
		q := analysisQuery{Query: item.Pattern, Mode: searchMode(item.Regex, item.IgnoreCase), Scope: "agent"}
		if !q.valid("search") {
			return false
		}
	}
	return true
}

// Optional flags must be JSON booleans. A null or coerced string must not
// silently change a search mode.
var searchFlags = jsonv2.WithUnmarshalers(jsonv2.UnmarshalFunc(func(raw []byte, flag *bool) error {
	switch string(raw) {
	case "true", "false":
		*flag = string(raw) == "true"
		return nil
	default:
		return errInvalid
	}
}))

func (j job) searchPages(ctx context.Context, raw string) ([]analysisPage, error) {
	var b searchBatch
	if len(raw) > maxAnalysisFrame || jsonv2.Unmarshal([]byte(raw), &b, searchFlags, jsonv2.RejectUnknownMembers(true)) != nil {
		return nil, errInvalid
	}
	data, err := j.analysisData(ctx, searchMany, b)
	if err != nil {
		return nil, err
	}
	return b.pages(data)
}

func (b searchBatch) pages(data []byte) ([]analysisPage, error) {
	pages, err := decodeBatchPages(data, len(b.Queries))
	if err != nil {
		return nil, err
	}
	for _, page := range pages {
		if !page.valid("search", "") || len(page.Hits) > maxPatternHits || page.More && len(page.Hits) != maxPatternHits {
			return nil, errWorker
		}
		for i, hit := range page.Hits {
			if hit.Caller != "" || hit.Name != "" || !isHex(hit.Digest) {
				return nil, errWorker
			}
			if i > 0 {
				prev := page.Hits[i-1]
				if hit.Path < prev.Path || hit.Path == prev.Path && hit.Line <= prev.Line {
					return nil, errWorker
				}
			}
		}
	}
	return pages, nil
}

type searchFormat uint8

const (
	searchCoordinates searchFormat = iota
	searchExcerpts
)

// Keep verification results in query order. Group only the work by path,
// so repeated patterns share a single validated read of each file.
type searchMatch struct {
	hit     analysisHit
	valid   bool
	preview string
}

func groupMatches(pages []analysisPage) ([][]searchMatch, map[string][]*searchMatch) {
	groups := make([][]searchMatch, len(pages))
	files := make(map[string][]*searchMatch)
	for i, page := range pages {
		groups[i] = make([]searchMatch, len(page.Hits))
		for k, hit := range page.Hits {
			m := &groups[i][k]
			m.hit = hit
			files[hit.Path] = append(files[hit.Path], m)
		}
	}
	return groups, files
}

func (j job) verifyMatches(ctx context.Context, matches []*searchMatch, format searchFormat) error {
	var source sourceLines
	for _, m := range matches {
		if err := ctx.Err(); err != nil {
			return err
		}
		h := m.hit
		m.valid = source.verified(j.folder, h, maxAgentSource)
		if m.valid && format == searchExcerpts {
			m.preview = cleanSnippet(searchExcerpt(source.lines[h.Line-1], h.Column, 64, 400))
		}
	}
	return nil
}

// Spend the shared budget in request order, even for duplicate patterns.
// The coordinates returned to Pi never include text from the host's reads.
func collectSearch(pages []analysisPage, groups [][]searchMatch) ([]analysisPage, [][]string) {
	verified := make([]analysisPage, len(pages))
	previews := make([][]string, len(pages))
	remaining := maxBatchHits
	for i, group := range groups {
		page := analysisPage{Limited: pages[i].Limited, More: pages[i].More}
		for _, m := range group {
			if !m.valid || remaining == 0 {
				page.Limited = true
				continue
			}
			page.Hits = append(page.Hits, m.hit)
			previews[i] = append(previews[i], m.preview)
			remaining--
		}
		verified[i] = page
	}
	return verified, previews
}

func (j job) verifiedSearch(ctx context.Context, pages []analysisPage, format searchFormat) ([]byte, error) {
	groups, files := groupMatches(pages)
	for _, matches := range files {
		if err := j.verifyMatches(ctx, matches, format); err != nil {
			return nil, err
		}
	}
	verified, previews := collectSearch(pages, groups)
	if format == searchCoordinates {
		return jsonv2.Marshal(verified)
	}
	return renderSearch(verified, previews), nil
}

func renderSearch(pages []analysisPage, previews [][]string) []byte {
	// Reserve room for all headings and truncation notices.
	const maxText = codePageBytes - maxSearchPatterns*40
	var text strings.Builder
	for i := range pages {
		p := &pages[i]
		fmt.Fprintf(&text, "[%d] search\n", i+1)
		truncated := p.Limited || p.More
		for k, h := range p.Hits {
			line := fmt.Sprintf("%s:%d:%s\n", cleanSnippet(h.Path), h.Line, previews[i][k])
			if text.Len()+len(line) > maxText {
				truncated = true
				break
			}
			text.WriteString(line)
		}
		if truncated {
			text.WriteString("[truncated]\n")
		} else if len(p.Hits) == 0 {
			text.WriteString("No matches.\n")
		}
	}
	return []byte(text.String())
}

func (t *tools) runSearchBatch(ctx context.Context, raw string, format searchFormat) (string, []byte) {
	pages, err := t.searchPages(ctx, raw)
	var data []byte
	if err == nil {
		data, err = t.verifiedSearch(ctx, pages, format)
	}
	switch {
	case ctx.Err() != nil:
		return "cancelled", nil
	case err == errInvalid:
		return "invalid", nil
	case err != nil || len(data) > toolLimit:
		return "failed", nil
	default:
		return "ok", data
	}
}
