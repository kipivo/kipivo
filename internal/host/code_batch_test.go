package host

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestCodeBatchMatchesSingleLookups(t *testing.T) {
	h, run := codeFixture(t)
	ctx, rev := t.Context(), h.space.version
	queries := []CodeLookup{
		{Op: "find_definition", Query: "total"},
		{Op: "find_symbol", Query: "ToT"},
		{Op: "find_callers", Query: "total"},
		{Op: "find_references", Query: "total"},
		{Op: "find_imports", Query: "./rates"},
		{Op: "find_definition", Query: "absent"},
		{Op: "find_definition", Query: "total"},
	}
	rows, err := h.CodeBatch(ctx, rev, queries)
	if err != nil || len(rows) != len(queries) {
		t.Fatalf("code batch failed: %v", err)
	}
	for i, q := range queries {
		single, err := h.Code(ctx, rev, CodeQuery{Operation: q.Op, Query: q.Query, Offset: q.Offset})
		if err != nil || !reflect.DeepEqual(single, rows[i]) || strings.Contains(rows[i].Text(), "-data") {
			t.Fatalf("item %d disagrees with single query: %v", i, err)
		}
	}
	if rows, err := h.CodeBatch(ctx, rev+1, queries); err == nil || rows != nil {
		t.Fatal("accepted stale revision")
	}
	aborted, cancel := context.WithCancel(ctx)
	cancel()
	raw, _ := json.Marshal(lookupBatch{queries})
	if status, text := run.native(aborted, batchLookup, string(raw)); status != "cancelled" || len(text) != 0 {
		t.Fatal("did not cancel complete batch", status)
	}
}

func TestCodeBatchPaginationAndReverification(t *testing.T) {
	h, run := codeFixture(t)
	ctx := t.Context()
	var body strings.Builder
	for i := range 103 {
		fmt.Fprintf(&body, "export function thing%d() { return %d }\n", i, i)
	}
	projectFixture(t, h, "all.ts", body.String())
	batch := lookupBatch{Queries: []CodeLookup{{Op: "find_symbol", Query: "thing"}, {Op: "find_definition", Query: "total"}}}
	for _, offset := range []int{0, 50, 100} {
		batch.Queries[0].Offset = offset
		results, err := h.CodeBatch(ctx, h.space.version, batch.Queries)
		if err != nil || len(results) != 2 {
			t.Fatal("missing batch", err)
		}
		n := min(50, 103-offset)
		wantNext := 0
		if offset+n < 103 {
			wantNext = offset + n
		}
		if len(results[0].Locations) != n || results[0].Locations[0].Line != offset+1 || results[0].Next != wantNext || results[0].Limited ||
			len(results[1].Locations) != 1 || results[1].Next != 0 {
			t.Fatal("page position mixed across items", offset)
		}
	}
	pages, err := run.job.analyzeBatch(ctx, batch)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(run.folder.path, "all.ts"), []byte(strings.Repeat("function changed() {}\n", 103)), 0600); err != nil {
		t.Fatal(err)
	}
	page, err := run.job.codePage(ctx, CodeQuery{Operation: "find_symbol", Offset: 100}, pages[0], codePageBytes/2)
	if err != nil || len(page.Locations) != 0 || !page.Limited {
		t.Fatal("stale excerpts returned", err)
	}
	results, err := h.CodeBatch(ctx, h.space.version, batch.Queries)
	if err != nil || len(results[0].Locations) != 0 || results[0].Limited || len(results[1].Locations) != 1 {
		t.Fatal("changed file not reconciled", err)
	}
}

func TestCodeBatchRejectsUntrustedRequests(t *testing.T) {
	h, run := codeFixture(t)
	const valid = `{"op":"find_definition","query":"total"}`
	for _, bad := range []string{
		`{"op":"exec","query":"total"}`, `{"op":"search","query":"total"}`,
		`{"op":"batch_lookup","query":"total"}`, `{"op":"project_context","query":"total"}`,
		`{"op":"find_symbol","query":"total","scope":"visible"}`, `{"op":"find_symbol","query":"total","path":"invoice.ts"}`,
		`{"op":"find_symbol","query":"total","offset":-1}`, `{"op":"find_callers","query":"total","offset":25000}`,
		`{"op":"find_symbol","query":"total","offset":null}`, `{"op":"find_symbol","query":"total","offset":"0"}`,
		`{"op":"find_definition","query":"total","offset":0.1}`,
		`{"op":"find_symbol","op":"find_definition","query":"total"}`, `{"op":"find_symbol","query":"total","QUERY":"x"}`,
		`{"op":"find_symbol","query":"one\ntwo"}`, `{"op":"find_imports","query":" "}`,
		`{"op":"find_symbol","query":"` + strings.Repeat("界", 171) + `"}`,
	} {
		raw := `{"queries":[` + valid + "," + bad + `]}`
		if (coreRead{batchLookup, raw}).shareable() {
			t.Errorf("shared invalid batch: %q", bad)
		}
		if status, text := run.native(t.Context(), batchLookup, raw); status != "invalid" || len(text) != 0 {
			t.Fatal("accepted invalid item", bad, status)
		}
	}
	for _, raw := range []string{`{}`, `{"queries":[]}`, `{"queries":null}`, `{"queries":[` + strings.Repeat(valid+",", 16) + valid + `]}`, `{"queries":[` + valid + `],"terms":[]}`} {
		if status, _ := run.native(t.Context(), batchLookup, raw); status != "invalid" {
			t.Fatal("invalid payload accepted", status)
		}
	}
	// Each query fits on its own, but JSON escaping overflows the shared frame.
	var large []CodeLookup
	for range MaxCodeLookups {
		large = append(large, CodeLookup{Op: "find_references", Query: strings.Repeat("&", 512)})
	}
	if rows, err := h.CodeBatch(t.Context(), h.space.version, large); err != errInvalid || rows != nil {
		t.Fatal("accepted overlong frame", err)
	}
	if status, _ := run.native(t.Context(), batchLookup, `{"queries":[`+valid+`,{"query":"total","offset":0,"op":"find_callers"}]}`); status != "ok" {
		t.Fatal("invalid request damaged next call", status)
	}
}

func TestCodeBatchRejectsMalformedReplies(t *testing.T) {
	item := CodeLookup{Op: "find_symbol", Query: "foo"}
	batch := lookupBatch{Queries: []CodeLookup{item, item}}
	const first = `{"position":1,"page":{"hits":[],"limited":false,"more":false}}`
	const second = `{"position":2,"page":{"hits":[],"limited":false,"more":false}}`
	for _, bad := range []string{
		`null`, `[]`, "[" + first + "]", "[" + first + "," + first + "]", "[" + second + "," + first + "]", "[" + first + "," + second + "," + second + "]",
		"[" + first + "," + second + "]{}",
		"[" + first + `,{"position":2,"page":{"hits":null}}]`,
		"[" + first + `,{"position":2,"page":{"hits":[],"more":false}}]`,
		"[" + first + `,{"position":2,"page":{"hits":[],"limited":false,"more":null}}]`,
		"[" + first + `,{"position":2,"page":{"hits":[],"more":true}}]`,
		"[" + first + `,{"position":2,"page":{"hits":[],"text":"untrusted"}}]`,
		"[" + first + `,{"position":7,"position":2,"page":{"hits":[]}}]`,
		"[" + first + `,{"position":2,"page":{"hits":[{"path":".env","line":1,"end":1,"kind":"definition","name":"x","digest":"` + strings.Repeat("a", 64) + `"}]}}]`,
	} {
		if p, err := batch.pages([]byte(bad)); err != errWorker || p != nil {
			t.Fatal("accepted corrupt batch", bad)
		}
	}
	if p, err := batch.pages([]byte("[" + first + "," + second + "]")); err != nil || len(p) != 2 {
		t.Fatal("valid reply rejected", err)
	}
}

func TestCodeBatchChecksQueryAndPageBoundaries(t *testing.T) {
	b := lookupBatch{Queries: []CodeLookup{{Op: "find_definition", Query: " foo "}, {Op: "find_definition", Query: "bar"}}}
	hit := analysisHit{Path: "demo.ts", Line: 1, End: 1, Kind: "definition", Name: "foo", Digest: strings.Repeat("a", 64)}
	page := analysisPage{Hits: []analysisHit{hit}}
	check := func(ok bool) {
		t.Helper()
		raw, err := json.Marshal([]any{map[string]any{"position": 1, "page": page}, map[string]any{"position": 2, "page": analysisPage{Hits: []analysisHit{}}}})
		if err != nil {
			t.Fatal(err)
		}
		results, err := b.pages(raw)
		if ok && (err != nil || len(results) != 2) || !ok && (err != errWorker || results != nil) {
			t.Fatalf("expected valid=%t for %d hits, more=%t at %d: %v", ok, len(page.Hits), page.More, b.Queries[0].Offset, err)
		}
	}
	check(true)
	page.Hits[0].Name = "bar"
	check(false)
	page.Hits[0] = hit
	page.More = true
	check(false)
	for len(page.Hits) < filePageSize/2 {
		page.Hits = append(page.Hits, hit)
	}
	check(true)
	b.Queries[0].Offset = maxListing - len(page.Hits)
	check(false)
	page.More = false
	check(true)
	b.Queries[0].Offset++
	check(false)
	b.Queries[0].Offset = 0
	page.Hits = append(page.Hits, hit)
	check(false)
}
