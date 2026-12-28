package host

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"unicode/utf8"
)

func codeFixture(t *testing.T) (*Host, *tools) {
	t.Helper()
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	projectFixture(t, h, ".gitignore", "ignored.ts\n")
	projectFixture(t, h, "ignored.ts", "function total() { return 'ignored-data' }\n")
	projectFixture(t, h, ".hidden.ts", "function total() { return 'hidden-data' }\n")
	projectFixture(t, h, "rates.ts", "export function rate() { return 0.25 }\n")
	projectFixture(t, h, "invoice.ts", "import { rate } from './rates'\nexport function total() { return rate() }\nexport function receipt() { return total() }\n// total()\n")
	return h, &tools{job: job{runtime: h.runtime, folder: h.space.folder, contextTerms: []string{"total"}}}
}

func TestCodeQueriesBothEngines(t *testing.T) {
	h, run := codeFixture(t)
	raw, err := os.ReadFile("../../tests/fixtures/code-tools.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, Output string
		Input        json.RawMessage
	}
	if err := json.Unmarshal(raw, &cases); err != nil || len(cases) != 7 {
		t.Fatal("invalid code tool contract", err)
	}
	for _, tc := range cases {
		encoded, err := json.Marshal(tc.Input)
		if err != nil {
			t.Fatal(err)
		}
		input := string(encoded)
		status, text := run.native(t.Context(), tc.Name, input)
		if status != "ok" || string(text) != tc.Output || strings.Contains(string(text), "-data") {
			t.Fatalf("%s: %s %q", tc.Name, status, text)
		}
		answer, err := run.handle(t.Context(), prefix+"1\tcode\t"+tc.Name+"\t"+input)
		if err != nil || answer != prefix+"1\tok\t"+strings.ReplaceAll(string(text), "\n", prefix)+"\n" {
			t.Fatalf("%s engine drift: %v %q", tc.Name, err, answer)
		}
	}
	if status, text := run.native(t.Context(), "project_context", `{}`); status != "ok" || !strings.Contains(string(text), "rates.ts:1-1 [dependency]") {
		t.Fatal("implicit question hints", status, string(text))
	}
	if status, text := run.native(t.Context(), "search", `{"pattern":"^EXPORT.*total","regex":true}`); status != "ok" || !strings.Contains(string(text), "invoice.ts:2") {
		t.Fatal("native search", status, string(text))
	}
	if status, text := run.search(t.Context(), "regex-i", "^EXPORT.*total"); status != "ok" || !strings.Contains(string(text), "invoice.ts") {
		t.Fatal("Pi search", status)
	}
	rows, err := h.ProjectFiles(t.Context(), h.space.version, FileQuery{Mode: "symbol", Query: "tot"})
	if err != nil || len(rows.Entries) != 1 || rows.Entries[0].Line != 2 || rows.Entries[0].Version == "" {
		t.Fatal("visible symbol", err, rows)
	}
}

func TestCodeContextBudgetAndHints(t *testing.T) {
	h, run := codeFixture(t)
	h.space.sources.profiles = []Profile{{ID: "builtin", Name: "Local"}}
	h.space.startChat("builtin")
	projectFixture(t, h, "说明.ts", "export function amount() {\r\n"+strings.Repeat("  // 合计金額💬💬💬💬💬💬\x1b\x1e\u202e\r\n", 23)+"}\n")
	run.contextPath = "说明.ts"
	run.contextTerms = nil
	status, raw := run.native(t.Context(), "project_context", `{"maxBytes":512}`)
	if status != "ok" || len(raw) > 512 || !utf8.Valid(raw) || strings.ContainsAny(string(raw), "\r\x1b\x1e\u202e") || !strings.Contains(string(raw), "[current]") {
		t.Fatal("snippet budget or framing", status, len(raw), string(raw))
	}
	for _, path := range []string{"invoice.ts", ""} {
		r, err := h.captureTurn(TurnRequest{Question: "调用total的函数", ActivePath: path, References: []FileReference{{Path: "skip.ts", Side: "before"}, {Path: "skip2.ts", TaskID: "other"}, {Path: "rates.ts"}}}, func() {})
		if err != nil {
			t.Fatal(err)
		}
		if path == "" {
			path = "rates.ts"
		}
		if r.job.contextPath != path || !strings.Contains(strings.Join(r.job.contextTerms, " "), "total") || strings.Contains(r.prompt, path) {
			t.Fatal("turn hints must be local until requested")
		}
	}
}

func TestContextRejectsExtraFragmentsAndContinuation(t *testing.T) {
	hit := analysisHit{Path: "main.go", Line: 1, End: 18, Kind: "symbol", Digest: strings.Repeat("0", 64)}
	page := analysisPage{}
	for range 8 {
		page.Hits = append(page.Hits, hit)
	}
	if !page.valid("project_context", "") {
		t.Fatal("eight fragments must fit")
	}
	page.More = true
	if page.valid("project_context", "") {
		t.Fatal("context must be returned in one page")
	}
	page.More = false
	page.Hits = append(page.Hits, hit)
	if page.valid("project_context", "") {
		t.Fatal("context exceeded its fragment limit")
	}
	loc := CodeLocation{Path: "code\u202e.go", Kind: "call", Name: "tr\u2066ial", Caller: "ma\u202din", Line: 3, Text: "trial()"}
	if got := loc.render(); got != "code.go:3 [call trial in main] trial()\n" {
		t.Fatal("unsafe source label", got)
	}
}

func TestCodeArgumentsAndVerification(t *testing.T) {
	h, run := codeFixture(t)
	for _, tc := range []struct{ op, raw string }{
		{"project_context", `{"query":"foo","maxBytes":0}`}, {"project_context", `{"query":"foo","maxBytes":511}`},
		{"project_context", `{"terms":["private"]}`}, {"find_definition", `{"query":"x","scope":"visible"}`},
		{"find_imports", `{}`}, {"find_imports", `{"path":"../outside.ts"}`}, {"find_callers", `{"query":"hi","offset":-1}`},
		{"find_references", `{"query":"foo","path":".env"}`}, {"write", `{"path":"surprise","content":"untrusted"}`},
	} {
		answer, err := run.handle(t.Context(), prefix+"1\tcode\t"+tc.op+"\t"+tc.raw)
		if err != nil || !strings.HasPrefix(answer, prefix+"1\tinvalid\t") {
			t.Fatal(tc.op, answer, err)
		}
	}
	page, err := run.analyze(t.Context(), "find_definition", analysisQuery{Query: "total"})
	if err != nil || len(page.Hits) != 1 {
		t.Fatal(err, page)
	}
	raw, _ := json.Marshal(page)
	if strings.Contains(string(raw), "return rate") {
		t.Fatal("reader passed file bodies to service")
	}
	projectFixture(t, h, "invoice.ts", "// new file\n// external content\n")
	var source sourceLines
	if source.verified(run.folder, page.Hits[0], maxAgentSource) {
		t.Fatal("stale result exposed replacement")
	}
	if _, err := h.Code(t.Context(), h.space.version+1, CodeQuery{Operation: "files"}); err == nil {
		t.Fatal("stale project revision")
	}
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if status, _ := run.runCode(cancelled, CodeQuery{Operation: "find_definition", Query: "rate"}); status != "cancelled" {
		t.Fatal("cancelled query", status)
	}
}

func TestCodeLateSearchMatch(t *testing.T) {
	h, run := codeFixture(t)
	first := strings.Repeat("界💬", 80000)
	projectFixture(t, h, "dense.txt", first+"needle-at-end")
	status, raw := run.search(t.Context(), "regex", "needle.*end")
	var hit analysisHit
	if status != "ok" || len(raw) > 300 || strings.Contains(string(raw), "needle") || json.Unmarshal(raw, &hit) != nil || hit.Column != len(first) {
		t.Fatal("unbounded search frame or wrong column", status, len(raw), hit.Column)
	}
	result, err := h.Code(t.Context(), h.space.version, CodeQuery{Operation: "search", Query: "needle.*end", Regex: true})
	if err != nil || !strings.Contains(result.Text(), "needle-at-end") || !utf8.ValidString(result.Text()) {
		t.Fatal("match outside preview", err)
	}
}

func TestCodePaging(t *testing.T) {
	h, _ := codeFixture(t)
	var code strings.Builder
	for i := 0; i < 125; i++ {
		fmt.Fprintf(&code, "function example%d() { return %d }\n", i, i)
	}
	projectFixture(t, h, "all.ts", code.String())
	q := CodeQuery{Operation: "find_symbol", Query: "example"}
	first, err := h.Code(t.Context(), h.space.version, q)
	if err != nil || first.Next != 100 || len(first.Locations) != 100 || first.Limited {
		t.Fatal(err, first.Next, len(first.Locations))
	}
	q.Offset = first.Next
	second, err := h.Code(t.Context(), h.space.version, q)
	if err != nil || second.Next != 0 || len(second.Locations) != 25 || second.Locations[0].Line != 101 {
		t.Fatal("second page", err)
	}
}
