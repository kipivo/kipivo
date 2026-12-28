package host

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestSearchManyBothEngines(t *testing.T) {
	h, worker := codeFixture(t)
	ctx := t.Context()
	raw := `{"queries":[{"pattern":"Total","ignoreCase":true},{"pattern":"^export.*total","regex":true},{"pattern":"absent"},{"pattern":"Total","ignoreCase":true}]}`
	status, text := worker.native(ctx, batchSearch, raw)
	if status != "ok" || strings.Count(string(text), "invoice.ts:2:") != 3 || strings.Contains(string(text), "-data") || !strings.Contains(string(text), "[3] search\nNo matches.") {
		t.Fatalf("native: %s", status)
	}
	frame, err := worker.handle(ctx, prefix+"1\tbatch_search\t\t"+raw)
	var pages []analysisPage
	body, _ := strings.CutPrefix(frame, prefix+"1\tok\t")
	if err != nil || json.Unmarshal([]byte(body), &pages) != nil || len(pages) != 4 || len(pages[0].Hits) != 3 || len(pages[1].Hits) != 2 || pages[1].Hits[0].Line != 2 || pages[1].Hits[1].Line != 3 || len(pages[2].Hits) != 0 || len(pages[3].Hits) != 3 || strings.Contains(frame, "function total") || strings.Contains(frame, "ignored.ts") {
		var counts []int
		for _, page := range pages {
			counts = append(counts, len(page.Hits))
		}
		t.Fatalf("batch_search: %v, valid JSON %v, group sizes %v", err, json.Valid([]byte(body)), counts)
	}
	pages, err = worker.searchPages(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	projectFixture(t, h, "invoice.ts", "changed\n")
	result, err := worker.verifiedSearch(ctx, pages, searchCoordinates)
	if err != nil || strings.Contains(string(result), "invoice.ts") || !strings.Contains(string(result), `"limited":true`) {
		t.Fatal("stale batch was not dropped", err)
	}
}

func TestSearchManyContract(t *testing.T) {
	h, worker := codeFixture(t)
	projectFixture(t, h, "all.txt", strings.Repeat("needle\n", 30))
	query := `{"pattern":"needle"}`
	raw := func(n int) string { return `{"queries":[` + strings.Repeat(query+",", n-1) + query + "]}" }
	status, text := worker.native(t.Context(), batchSearch, raw(5))
	if status != "ok" || strings.Count(string(text), "all.txt:") != 80 || !strings.Contains(string(text), "[5] search\n[truncated]") {
		t.Fatal("total result budget", status)
	}
	for _, bad := range []string{raw(6), `{"queries":[]}`, `{"queries":[{"pattern":"X","regex":null}]}`, `{"queries":[{"pattern":"X","scope":"visible"}]}`, `{"queries":[{"pattern":"X","pattern":"Y"}]}`, `{"queries":[{"pattern":"X\nY"}]}`, `{"queries":[{"pattern":"X\u001eY"}]}`} {
		if status, out := worker.native(t.Context(), batchSearch, bad); status != "invalid" || len(out) != 0 {
			t.Fatal("accepted invalid batch", status)
		}
		if (coreRead{searchMany, bad}).shareable() {
			t.Fatal("forwarded invalid query")
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if status, out := worker.native(ctx, batchSearch, raw(2)); status != "cancelled" || len(out) != 0 {
		t.Fatal("cancelled batch", status)
	}
	b := searchBatch{Queries: []searchPattern{{Pattern: "one"}, {Pattern: "two"}}}
	const frame = `{"position":1,"page":{"hits":[],"limited":false,"more":false}}`
	for _, s := range []string{"[]", "[" + frame + "]", "[" + frame + "," + frame + "]", "[" + strings.Replace(frame, "1", "2", 1) + "," + frame + "]"} {
		if pages, err := b.pages([]byte(s)); err == nil || pages != nil {
			t.Fatal("accepted missing or reordered pages")
		}
	}
}
