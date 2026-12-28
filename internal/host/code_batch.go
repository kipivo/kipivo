package host

import (
	"context"
	jsonv2 "encoding/json/v2"
	"fmt"
	"strconv"
	"strings"
)

const (
	batchLookup = "batch_lookup"
	// MaxCodeLookups bounds work in one project-wide reader request.
	MaxCodeLookups = 16
)

// CodeLookup is a project-wide syntax query. A batch cannot carry grants,
// file scopes, question hints or commands for another reader operation.
type CodeLookup struct {
	Op     string `json:"op"`
	Query  string `json:"query"`
	Offset int    `json:"offset,omitempty"`
}

type lookupBatch struct {
	Queries []CodeLookup `json:"queries"`
}

// The only integer in a tool request is the optional offset. If present,
// it must be an unsigned JSON integer. In particular, null is not page zero.
var lookupOffsets = jsonv2.WithUnmarshalers(jsonv2.UnmarshalFunc(func(raw []byte, offset *int) error {
	n, err := strconv.ParseUint(string(raw), 10, 31)
	if err != nil {
		return errInvalid
	}
	*offset = int(n)
	return nil
}))

func (b lookupBatch) valid(op string) bool {
	if op != batchLookup || len(b.Queries) < 1 || len(b.Queries) > MaxCodeLookups {
		return false
	}
	for _, item := range b.Queries {
		q := analysisQuery{Query: item.Query, Offset: item.Offset}
		if !isLookup(item.Op) || !q.valid(item.Op) {
			return false
		}
	}
	return true
}

// CodeBatch returns one result per request, including empty and duplicate
// lookups. Next is always relative to the individual query.
func (h *Host) CodeBatch(ctx context.Context, revision int, queries []CodeLookup) ([]CodeResult, error) {
	return readProject(h, revision, func(folder identity) ([]CodeResult, error) {
		return (job{runtime: h.runtime, folder: folder}).codeBatch(ctx, lookupBatch{queries})
	})
}

func (j job) codeBatch(ctx context.Context, b lookupBatch) ([]CodeResult, error) {
	pages, err := j.analyzeBatch(ctx, b)
	if err != nil {
		return nil, err
	}
	out := make([]CodeResult, len(pages))
	for i, page := range pages {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		item := b.Queries[i]
		q := CodeQuery{Operation: item.Op, Query: item.Query, Offset: item.Offset}
		out[i], err = j.codePage(ctx, q, page, q.byteLimit()/len(pages))
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (j job) analyzeBatch(ctx context.Context, b lookupBatch) ([]analysisPage, error) {
	raw, err := j.analysisData(ctx, batchLookup, b)
	if err != nil {
		return nil, err
	}
	return b.pages(raw)
}

func (b lookupBatch) pages(data []byte) ([]analysisPage, error) {
	pages, err := decodeBatchPages(data, len(b.Queries))
	if err != nil {
		return nil, err
	}
	share := filePageSize / len(pages)
	for i, page := range pages {
		item := b.Queries[i]
		if !page.valid(item.Op, "") || len(page.Hits) > share ||
			item.Offset+len(page.Hits) > maxListing || page.More && (len(page.Hits) != share || item.Offset+len(page.Hits) >= maxListing) {
			return nil, errWorker
		}
		if item.Op != "find_symbol" && item.Op != "find_imports" {
			name := strings.TrimSpace(item.Query)
			for _, hit := range page.Hits {
				if hit.Name != name {
					return nil, errWorker
				}
			}
		}
	}
	return pages, nil
}

func (t *tools) runCodeBatch(ctx context.Context, raw string) (string, []byte) {
	var b lookupBatch
	// The model may order fields freely. Reject duplicate keys, unknown
	// fields, invalid UTF-8 and trailing records before canonical encoding.
	if len(raw) > maxAnalysisFrame || jsonv2.Unmarshal([]byte(raw), &b, lookupOffsets, jsonv2.RejectUnknownMembers(true)) != nil {
		return "invalid", nil
	}
	results, err := t.job.codeBatch(ctx, b)
	if ctx.Err() != nil {
		return "cancelled", nil
	}
	if err == errInvalid {
		return "invalid", nil
	}
	if err != nil {
		return "failed", nil
	}
	var out strings.Builder
	for i, r := range results {
		q := b.Queries[i]
		fmt.Fprintf(&out, "[%d] %s\n", i+1, q.Op)
		text := r.toolText(codePageBytes / len(results))
		out.WriteString(text)
		if !strings.HasSuffix(text, "\n") {
			out.WriteByte('\n')
		}
	}
	return "ok", []byte(out.String())
}
