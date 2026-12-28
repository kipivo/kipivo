package host

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func projectFixture(t *testing.T, h *Host, name, text string) string {
	t.Helper()
	path := filepath.Join(h.space.folder.path, name)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestProjectFilesVisiblePageAndSearch(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	rev := h.space.version
	projectFixture(t, h, "Receipts/budget.csv", "item,value\n交通,980\n")
	for _, name := range []string{".env", ".git/config", "private.pem", "id_rsa", "node_modules/package.json", "dist/app.js"} {
		projectFixture(t, h, name, "交通")
	}
	external := filepath.Join(t.TempDir(), "foreign.txt")
	if err := os.WriteFile(external, []byte("交通"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(external, filepath.Join(h.space.folder.path, "linked.txt")); err != nil {
		t.Fatal(err)
	}
	_ = os.Symlink(filepath.Dir(external), filepath.Join(h.space.folder.path, "redirect"))
	for i := range 101 {
		projectFixture(t, h, fmt.Sprintf("file-%03d.txt", i), "ok")
	}
	page, err := h.ProjectFiles(t.Context(), rev, FileQuery{Mode: "directory"})
	if err != nil || !page.More || page.Next != 100 || len(page.Entries) != 100 || page.Entries[0].Path != "Receipts" || !page.Entries[0].Directory {
		t.Fatal("first page", err, len(page.Entries))
	}
	page, err = h.ProjectFiles(t.Context(), rev, FileQuery{Mode: "directory", Offset: page.Next, Cursor: page.Cursor})
	if err != nil || page.More || len(page.Entries) != 2 || page.Entries[1].Path != "file-100.txt" {
		t.Fatal("last page", err, page)
	}
	for _, q := range []FileQuery{{Mode: "directory", Directory: "Receipts"}, {Mode: "name", Query: "BuDg"}} {
		page, err = h.ProjectFiles(t.Context(), rev, q)
		if err != nil || len(page.Entries) != 1 || page.Entries[0].Path != "Receipts/budget.csv" {
			t.Fatal(q, page, err)
		}
	}
	for _, name := range []string{"..", ".git", "redirect", "Receipts/..", "/tmp", "dist"} {
		if _, err := h.ProjectFiles(t.Context(), rev, FileQuery{Mode: "directory", Directory: name}); err == nil {
			t.Fatal("unsafe directory", name)
		}
	}
	for _, name := range []string{"linked.txt", "redirect/foreign.txt", ".env", "../foreign.txt", "x\n.txt", "dist/app.js"} {
		if _, err := h.ProjectFile(rev, name); err == nil {
			t.Fatal("unsafe file", name)
		}
	}
	if _, err := h.ProjectFiles(t.Context(), rev+1, FileQuery{Mode: "recent"}); err != errGone {
		t.Fatal("stale", err)
	}
	page, err = h.ProjectFiles(t.Context(), rev, FileQuery{Mode: "content", Query: "交通"})
	if err != nil || len(page.Entries) != 1 || page.Entries[0].Line != 2 || page.Entries[0].Excerpt != "交通,980" {
		t.Fatal(page, err)
	}
}

func TestInspectorReadsCanRefreshTogether(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	rev := h.space.version
	projectFixture(t, h, "review.txt", "new text")
	// Hold one reader across a post-save refresh. A collision must never
	// turn a successful save into a blank file view.
	if err := h.lockReadRevision(rev); err != nil {
		t.Fatal(err)
	}
	defer h.mu.RUnlock()
	if file, err := h.ProjectFile(rev, "review.txt"); err != nil || file.Text != "new text" {
		t.Fatal("document", err)
	}
	if _, err := h.ProjectFiles(t.Context(), rev, FileQuery{Mode: "recent"}); err != nil {
		t.Fatal("recent", err)
	}
	if _, err := h.SearchChats(rev, "find"); err != nil {
		t.Fatal("chats", err)
	}
	if _, err := h.TaskIndex(rev); err != nil {
		t.Fatal("task list", err)
	}
	if _, err := h.Chat(rev, ChatRequest{Action: "new"}); err != errBusy {
		t.Fatal("concurrent mutation", err)
	}
	if _, err := h.ProjectFile(rev+1, "review.txt"); err != errGone {
		t.Fatal("stale document", err)
	}
}

func TestBrowseRestartsOnlyWhenConsumedSortKeysChange(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	for i := range 102 {
		projectFixture(t, h, fmt.Sprintf("entry%03d", i), "")
	}
	get := func(previous FilePage) FilePage {
		t.Helper()
		page, err := h.ProjectFiles(t.Context(), h.space.version, FileQuery{
			Mode: "directory", Offset: previous.Next, Cursor: previous.Cursor,
		})
		if err != nil {
			t.Fatal(err)
		}
		return page
	}
	first := get(FilePage{})
	if first.Reset || !listingCursor(first.Cursor) || first.Next != 100 {
		t.Fatal("invalid continuation")
	}
	added := projectFixture(t, h, "a-first", "")
	refresh := get(first)
	if !refresh.Reset || refresh.Next != 100 || refresh.Entries[0].Path != "a-first" {
		t.Fatal("insertion did not restart the page")
	}
	next := get(refresh)
	if next.Reset || next.More || next.Cursor != "" || len(next.Entries) != 3 || next.Entries[0].Path != "entry099" {
		t.Fatal("wrong continuation after insertion")
	}
	if err := os.Remove(added); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(h.space.folder.path, "entry001")); err != nil {
		t.Fatal(err)
	}
	refresh = get(first)
	if !refresh.Reset || refresh.Next != 100 || refresh.Entries[99].Path != "entry100" {
		t.Fatal("deletion lost the first entry on the next page")
	}
	projectFixture(t, h, "z-last", "")
	next = get(refresh)
	if next.Reset || len(next.Entries) != 2 || next.Entries[1].Path != "z-last" {
		t.Fatal("unread changes should not restart the page")
	}
	for _, q := range []FileQuery{
		{Mode: "directory", Cursor: first.Cursor},
		{Mode: "directory", Offset: first.Next},
		{Mode: "recent", Offset: first.Next},
		{Mode: "directory", Offset: 100, Cursor: "invalid"},
		{Mode: "name", Offset: 100, Cursor: first.Cursor},
	} {
		if _, err := h.ProjectFiles(t.Context(), h.space.version, q); err != errInvalid {
			t.Fatal("invalid cursor accepted")
		}
	}
}

func TestBrowseRechecksCandidatePageBeforeDisplay(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	j := job{runtime: h.runtime, folder: h.space.folder}
	for i := range filePageSize + 1 {
		file := projectFixture(t, h, fmt.Sprintf("entry%03d", i), "body")
		// Many filesystems have coarse time resolution. Paths break ties.
		timestamp := time.Unix(1700000000, 0)
		if err := os.Chtimes(file, timestamp, timestamp); err != nil {
			t.Fatal(err)
		}
	}
	q := FileQuery{Mode: "recent"}
	data, err := j.analysisData(t.Context(), recentFiles, analysisQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(j.folder.path, "entry012")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(j.folder.path, "entry012"), 0700); err != nil {
		t.Fatal(err)
	}
	page, err := j.checkedListing(t.Context(), q, data)
	if err != nil || len(page.Entries) != 99 || !page.Limited || !page.More || page.Next != 100 || page.Entries[12].Path != "entry013" {
		t.Fatal("filtered entry broke page or offset", err)
	}
	if _, err := j.checkedListing(t.Context(), FileQuery{Mode: "directory", Directory: "elsewhere"}, data); err != errWorker {
		t.Fatal("accepted another directory's page", err)
	}
	for _, bad := range []string{
		`{"entries":[],"more":false,"limited":false,"reset":true}`,
		`{"entries":[],"more":false,"limited":false,"cursor":"bad"}`,
		`{"entries":[],"more":true,"limited":false}`,
		`{"entries":[{"path":".env","modified":1,"directory":false}],"limited":false,"more":false}`,
		`{"entries":[{"path":"entry001","modified":1,"directory":false,"excerpt":"data"}],"limited":false,"more":false}`,
		`{"entries":[{"path":"entry001","modified":1,"directory":false},{"path":"entry001","modified":1,"directory":false}],"limited":false,"more":false}`,
		`{"entries":[{"path":"entry001","modified":1,"directory":false},{"path":"entry002","modified":2,"directory":false}],"limited":false,"more":false}`,
	} {
		if _, err := j.checkedListing(t.Context(), q, []byte(bad)); err != errWorker {
			t.Fatal("accepted invalid candidate page", err)
		}
	}
}

func TestBrowseRecentsAndAgentListing(t *testing.T) {
	h, worker := codeFixture(t)
	child := projectFixture(t, h, "src/inner/file.txt", "body")
	parent := filepath.Dir(child)
	root := h.space.folder.path
	newest := time.Now().Add(5 * time.Minute)
	if err := os.Chtimes(child, newest, newest); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, "empty"), 0700); err != nil {
		t.Fatal(err)
	}
	page, err := h.ProjectFiles(t.Context(), h.space.version, FileQuery{Mode: "recent"})
	if err != nil || len(page.Entries) != 4 || page.Entries[0].Path != "src/inner/file.txt" || page.Entries[0].Directory {
		t.Fatal("recent order or filters", err, len(page.Entries))
	}
	status, text := worker.native(t.Context(), "list", `{"path":"src"}`)
	if status != "ok" || string(text) != "{\"path\":\"src/inner\",\"directory\":true}\n" {
		t.Fatal("agent directory listing", status)
	}
	page, err = h.ProjectFiles(t.Context(), h.space.version, FileQuery{Mode: "directory", Directory: "empty"})
	if err != nil || len(page.Entries) != 0 || page.More || page.Next != 0 {
		t.Fatal("empty directory", err)
	}
	data, err := worker.analysisData(t.Context(), listDirectory, analysisQuery{Path: "src"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(parent, parent+"-old"); err != nil {
		t.Fatal(err)
	}
	page, err = worker.checkedListing(t.Context(), FileQuery{Mode: "directory", Directory: "src"}, data)
	if err != nil || !page.Limited || len(page.Entries) != 0 {
		t.Fatal("stale directory exposed", err)
	}
}

func TestInspectorTextSearchMatchesVisibleFiles(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	projectFixture(t, h, ".gitignore", "generated-note.txt\n")
	projectFixture(t, h, "generated-note.txt", "Visible-Term\n")
	projectFixture(t, h, "long line.csv", strings.Repeat("label,", 18000)+"\n")
	for _, name := range []string{"private.pem", ".data.txt", "dist/ignored.txt", "vendor/other.txt"} {
		projectFixture(t, h, name, "Visible-Term\n")
	}
	for query, want := range map[string]string{"visible-term": "generated-note.txt", "label": "long line.csv"} {
		page, err := h.ProjectFiles(t.Context(), h.space.version, FileQuery{Mode: "content", Query: query})
		if err != nil || page.Limited || page.More || len(page.Entries) != 1 || page.Entries[0].Path != want || page.Entries[0].Line != 1 || len(page.Entries[0].Excerpt) > 180 {
			t.Fatalf("missing or unbounded match for %q: %v, %d results", query, err, len(page.Entries))
		}
	}
	ignored, err := h.ProjectFiles(t.Context(), h.space.version, FileQuery{Mode: "content", Query: "visible-term", RespectIgnore: true})
	if err != nil || ignored.Limited || len(ignored.Entries) > 0 {
		t.Fatal("search ignored the user's scope", err)
	}
	worker := job{runtime: h.runtime, folder: h.space.folder}
	status, output := worker.search(t.Context(), "literal-i", "visible-term")
	if status != "ok" || strings.Contains(string(output), "generated-note.txt") {
		t.Fatal("interactive search changed agent ignore rules")
	}
}

func TestPrivateProjectSwitchConfirmsUnsentDraft(t *testing.T) {
	h := reviewHost(t)
	original := h.space.folder
	target := t.TempDir()
	h.dialogs.Pick = func(context.Context, bool, string) (string, error) { return target, nil }
	confirmed, calls := false, 0
	h.dialogs.Confirm = func(_ context.Context, kind, _, _, _ string) bool {
		if kind != "switch" {
			t.Fatal(kind)
		}
		calls++
		return confirmed
	}
	choose := func() {
		t.Helper()
		if _, err := h.ChooseWithDraft(t.Context(), h.space.version, "en", true); err != nil {
			t.Fatal(err)
		}
	}
	choose()
	if calls != 1 || h.space.folder.key() != original.key() {
		t.Fatal("canceled switch lost draft owner")
	}
	confirmed = true
	choose()
	if calls != 2 || h.space.folder.key() == original.key() {
		t.Fatal("confirmed switch did not occur")
	}
	choose()
	h.space.folder = identity{}
	choose()
	if calls != 2 {
		t.Fatal("initial or unchanged selection requested destructive confirmation")
	}
}

func TestRetryUsesOriginalVersionWithoutArchivingSelections(t *testing.T) {
	h := reviewHost(t)
	projectFixture(t, h, "report.txt", "fixture excerpt")
	rev := h.space.version
	file, err := h.ProjectFile(rev, "report.txt")
	if err != nil {
		t.Fatal(err)
	}
	msg := Exchange{Question: "Explain", HadReferences: true, PatchRequested: true, references: []FileReference{{Path: file.Path, Version: file.Version}}}
	h.space.current.messages = []Exchange{msg}
	saved := h.space.current.saved()
	raw, err := json.Marshal(saved)
	if err != nil || strings.Contains(string(raw), file.Path) || strings.Contains(string(raw), file.Version) || len(saved.Messages[0].references) != 0 {
		t.Fatal("saved chat contains retry coordinates")
	}
	h.space.permissions.write = true
	if _, err := h.RetryTurn(t.Context(), rev, 0, "en", nil); err != errReattach {
		t.Fatal("grants changed", err)
	}
	h.space.permissions.write = false
	projectFixture(t, h, file.Path, "replacement")
	if _, err := h.RetryTurn(t.Context(), rev, 0, "en", nil); err != errReferenceChanged {
		t.Fatal("stale retry", err)
	}
	h.space.current.messages = saved.Messages
	if _, err := h.RetryTurn(t.Context(), rev, 0, "en", nil); err != errReattach {
		t.Fatal("reopened retry should require reattachment", err)
	}
	if _, err := h.RetryTurn(t.Context(), rev, -1, "en", nil); err != errInvalid {
		t.Fatal("invalid message", err)
	}
}

func TestReferenceSizesUseTheExactPromptEncoding(t *testing.T) {
	h := reviewHost(t)
	rev := h.space.version
	var refs []FileReference
	for name, text := range map[string]string{"报价.txt": strings.Repeat("A&B", 2100), "notes.txt": "<🪄>\nquoted \"line\""} {
		projectFixture(t, h, name, text)
		f, err := h.ProjectFile(rev, name)
		if err != nil {
			t.Fatal(err)
		}
		refs = append(refs, FileReference{Path: f.Path, Version: f.Version})
	}
	sizes, err := h.ReferenceSizes(t.Context(), rev, refs)
	if err != nil || len(sizes) != 2 {
		t.Fatal(sizes, err)
	}
	encoded, err := h.referencePrompt(t.Context(), rev, refs)
	if err != nil || !strings.Contains(encoded, "A&B") || promptLimits.Header+sizes[0]+sizes[1] != utf8.RuneCountInString(encoded) {
		t.Fatal("budget mismatch", err)
	}
	h.space.sources.profiles = []Profile{{ID: "local", Name: "Local"}}
	h.space.startChat("local")
	left := maxPrompt - utf8.RuneCountInString(encoded) - promptLimits.Patch
	q := TurnRequest{Question: strings.Repeat("界", left), Patch: true, referenceText: encoded}
	if _, text, err := h.space.preparePrompt(q); err != nil || utf8.RuneCountInString(text) != maxPrompt {
		t.Fatal("exact limit", err)
	}
	q.Question += "x"
	if _, _, err := h.space.preparePrompt(q); err != errReferenceLimit {
		t.Fatal("over limit", err)
	}
	projectFixture(t, h, "oversize.txt", strings.Repeat("a", maxPrompt-1))
	f, err := h.ProjectFile(rev, "oversize.txt")
	if err != nil {
		t.Fatal(err)
	}
	oversize := []FileReference{{Path: f.Path, Version: f.Version}}
	if sizes, err := h.ReferenceSizes(t.Context(), rev, oversize); err != nil || len(sizes) != 1 || sizes[0]+promptLimits.Header <= maxPrompt {
		t.Fatal("oversize preflight lost its actual cost", err)
	}
	if _, err := h.referencePrompt(t.Context(), rev, oversize); err != errReferenceLimit {
		t.Fatal("oversize send", err)
	}
}

func TestProjectSearchCoordinatesAndLimits(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	rev := h.space.version
	for _, path := range []string{"目录甲/预算.txt", "目录乙/预算.txt", "A预算.txt"} {
		projectFixture(t, h, path, strings.Repeat("交通支出\n", 54))
	}
	page, err := h.ProjectFiles(t.Context(), rev, FileQuery{Mode: "name", Query: "预算"})
	if err != nil || len(page.Entries) != 3 || page.Entries[0].Path == page.Entries[1].Path || page.Entries[2].Path != "A预算.txt" {
		t.Fatal("prefix and relative path", page, err)
	}
	for _, tc := range []struct{ name, text string }{
		{"big.txt", strings.Repeat("x", maxView+1)},
		{"lines.txt", strings.Repeat("\n", 3501)},
		{"binary.txt", "\x00"},
		{"encoding.txt", "\xff"},
	} {
		projectFixture(t, h, tc.name, tc.text)
		if _, err := h.ProjectFile(rev, tc.name); err != errFile {
			t.Fatalf("opened %s: %v", tc.name, err)
		}
	}
	for _, q := range []FileQuery{{Mode: "content", Query: " "}, {Mode: "name", Query: "\x00"}, {Mode: "name", Offset: -1}, {Mode: "name", Offset: maxListing}, {Mode: "recent", Directory: "目录甲"}} {
		if _, err := h.ProjectFiles(t.Context(), rev, q); err != errInvalid {
			t.Fatal("invalid request", q, err)
		}
	}
	q := FileQuery{Mode: "content", Query: "支出"}
	seen := make(map[string]bool)
	for offset := 0; offset < 162; offset += filePageSize {
		q.Offset = offset
		page, err = h.ProjectFiles(t.Context(), rev, q)
		if err != nil || page.More != (offset == 0) || page.Limited {
			t.Fatal("content pagination", offset, err, page.More, page.Limited)
		}
		for _, hit := range page.Entries {
			id := fmt.Sprintf("%s:%d", hit.Path, hit.Line)
			file, err := h.ProjectFile(rev, hit.Path)
			if err != nil || hit.Version != file.Version || seen[id] || hit.Line < 1 || hit.Line > 54 {
				t.Fatal("invalid match or unstable page", id, err)
			}
			seen[id] = true
		}
	}
	if len(seen) != 162 {
		t.Fatalf("incomplete hits: %d", len(seen))
	}
}

func TestSearchKeepsOriginalUnicodeCoordinates(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	prefix := strings.Repeat("İ界💬", 80)
	line := prefix + "ΤΕΛΟΣ [a+b]" + strings.Repeat("尾", 200)
	h.space.current.Title = "Unrelated"
	h.space.current.messages = []Exchange{{Answer: line}}
	const query = "τελος [a+b]"
	hits, err := h.SearchChats(h.space.version, query)
	if err != nil || len(hits) != 1 || !strings.Contains(hits[0].Excerpt, "ΤΕΛΟΣ [a+b]") || utf8.RuneCountInString(hits[0].Excerpt) != 120 {
		t.Fatal("chat excerpt lost the literal match", err)
	}
	if hits, err := h.SearchChats(h.space.version, "a.b"); err != nil || len(hits) != 0 {
		t.Fatal("treated a literal as a pattern", err)
	}
	projectFixture(t, h, "note.txt", line+"\n")
	page, err := h.ProjectFiles(t.Context(), h.space.version, FileQuery{Mode: "content", Query: query})
	if err != nil || len(page.Entries) != 1 || !strings.Contains(page.Entries[0].Excerpt, "ΤΕΛΟΣ [a+b]") || utf8.RuneCountInString(page.Entries[0].Excerpt) != 180 {
		t.Fatal("file excerpt lost the literal match", err)
	}
}

func TestSearchChatsScopesAndStableDraftIdentity(t *testing.T) {
	h := reviewHost(t)
	rev := h.space.version
	current := h.space.current
	current.Title = "First"
	current.messages = []Exchange{{Question: "rail"}, {Answer: strings.Repeat("车", 180) + "Rail fee" + strings.Repeat("费", 180)}}
	h.space.restoreChats([]savedChat{{Chat: Chat{Title: "Train", ID: 99}, Messages: []Exchange{{Answer: "RAIL"}}}})
	old := h.space.chats[1]
	restored := savedChat{Chat: old.Chat, Messages: old.messages}
	// A new handle for the same restored chat keeps its key across windows.
	other := workspace{next: h.space.next}
	other.restoreChats([]savedChat{restored})
	again := other.chats[0]
	if current.ThreadID == "" || old.ThreadID == "" || current.ThreadID == old.ThreadID || old.ID == again.ID || old.ThreadID != again.ThreadID {
		t.Fatal("thread identity must survive a new window handle")
	}
	hits, err := h.SearchChats(rev, " rail ")
	if err != nil || len(hits) != 2 || hits[0].ID != current.ID || hits[0].Message != 1 || !strings.Contains(hits[0].Excerpt, "Rail fee") || len([]rune(hits[0].Excerpt)) > 120 || hits[1].ID != old.ID {
		t.Fatal("chat snippets", err)
	}
	if _, err := h.SearchChats(rev, "   "); err != errInvalid {
		t.Fatal("empty search", err)
	}
	h.dialogs.Pick = func(context.Context, bool, string) (string, error) { return t.TempDir(), nil }
	next, err := h.Choose(t.Context(), rev, "en")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.SearchChats(rev, "rail"); err != errGone {
		t.Fatal("stale query", err)
	}
	if hits, err := h.SearchChats(next.Revision, "rail"); err != nil || len(hits) != 0 {
		t.Fatal("previous project exposed", err)
	}
}

func TestProjectSaveApprovalAndUndo(t *testing.T) {
	for _, action := range []string{"save", "deny", "raced", "changed", "tampered", "undo-conflict"} {
		t.Run(action, func(t *testing.T) {
			h := reviewHost(t)
			rev := h.space.version
			path := projectFixture(t, h, "source.txt", "before\r\n")
			f, err := h.ProjectFile(rev, "source.txt")
			if err != nil {
				t.Fatal(err)
			}
			req := FileEdit{Path: f.Path, Version: f.Version, Text: "after\r\n", Locale: "en"}
			view, err := h.PreviewFile(rev, req)
			if err != nil || view.Stamp == "" || !strings.Contains(view.Diff, "+after\r\n") {
				t.Fatal("preview", err)
			}
			req.Stamp = view.Stamp
			confirmed := false
			h.dialogs.Confirm = func(_ context.Context, kind, locale, target, detail string) bool {
				if kind != "apply" || target != path || locale != "en" || detail == "" {
					t.Fatal("wrong confirmation")
				}
				confirmed = true
				if action == "raced" {
					projectFixture(t, h, f.Path, "someone else")
				}
				return action != "deny"
			}
			if action == "changed" {
				projectFixture(t, h, f.Path, "someone else")
			}
			if action == "tampered" {
				req.Text = "different"
			}
			state, err := h.SaveFile(t.Context(), rev, req)
			want := f.Text
			switch action {
			case "raced", "changed", "tampered":
				if err != errConflict || confirmed != (action == "raced") {
					t.Fatal("conflict", err, confirmed)
				}
				if action != "tampered" {
					want = "someone else"
				}
			case "deny":
				if err != errSaveCancelled || !confirmed || h.lastWrite != nil {
					t.Fatal("cancellation", err)
				}
			default:
				if err != nil || !confirmed || state.AllowWrite || state.LastWrite == nil || !state.LastWrite.Manual || state.LastWrite.Files[0].Added != 1 || state.LastWrite.Files[0].Removed != 1 {
					t.Fatal("save", err)
				}
				saved, _ := os.ReadFile(path)
				if string(saved) != req.Text {
					t.Fatal("not saved")
				}
				if action == "undo-conflict" {
					want = "someone else"
					projectFixture(t, h, f.Path, want)
				}
				_, err = h.UndoWrites(t.Context(), state.Revision, state.LastWrite.ID)
				if (err != nil) != (action == "undo-conflict") {
					t.Fatal("undo", err)
				}
			}
			result, _ := os.ReadFile(path)
			if string(result) != want {
				t.Fatal("unexpected write")
			}
		})
	}
	h := reviewHost(t)
	projectFixture(t, h, "main.go", "package main")
	f, _ := h.ProjectFile(h.space.version, "main.go")
	if _, err := h.PreviewFile(h.space.version, FileEdit{Path: f.Path, Version: f.Version, Text: "update"}); err != errFile {
		t.Fatal("allowed non-document edit")
	}
}

func TestStampedReferences(t *testing.T) {
	h := reviewHost(t)
	rev := h.space.version
	projectFixture(t, h, "data.csv", "item,price\nignored,20\n\"ride\nhome\",18\n")
	f, _ := h.ProjectFile(rev, "data.csv")
	ref := FileReference{Path: f.Path, Version: f.Version, Start: 3, End: 4, Header: 1}
	quote, err := h.referencePrompt(t.Context(), rev, []FileReference{ref})
	if err != nil || !strings.Contains(quote, "item,price") || !strings.Contains(quote, `ride\nhome`) || strings.Contains(quote, "ignored") {
		t.Fatal("selected record", err)
	}
	ref.End = 5
	if _, err := h.referencePrompt(t.Context(), rev, []FileReference{ref}); err != errInvalid {
		t.Fatal("phantom line")
	}
	ref.End = 4
	projectFixture(t, h, f.Path, "new data")
	if _, err := h.referencePrompt(t.Context(), rev, []FileReference{ref}); err != errReferenceChanged {
		t.Fatal("stale")
	}
	if _, err := h.referencePrompt(t.Context(), rev, make([]FileReference, 13)); err != errReferenceLimit {
		t.Fatal("too many")
	}
	projectFixture(t, h, f.Path, strings.Repeat("abc", maxPrompt))
	f, _ = h.ProjectFile(rev, f.Path)
	if _, err := h.referencePrompt(t.Context(), rev, []FileReference{{Path: f.Path, Version: f.Version}}); err != errReferenceLimit {
		t.Fatal("oversize")
	}
	h.runtime.Core = testCore(t)
	emptyRepository(t, h.space.folder.path)
	projectFixture(t, h, "first.txt", "alpha\n")
	projectFixture(t, h, "second.txt", "beta\n")
	refs := []FileReference{}
	for _, name := range []string{"first.txt", "second.txt"} {
		view, err := h.Inspect(t.Context(), rev, name)
		if err != nil {
			t.Fatal(err)
		}
		refs = append(refs, FileReference{Path: name, Version: view.Stamp, Side: "after", Start: 1, End: 1})
	}
	quote, err = h.referencePrompt(t.Context(), rev, refs)
	if err != nil || !strings.Contains(quote, "alpha") || !strings.Contains(quote, "beta") {
		t.Fatal("multi-file review", err)
	}
	projectFixture(t, h, "first.txt", "replaced\n")
	if _, err := h.referencePrompt(t.Context(), rev, refs); err != errReferenceChanged {
		t.Fatal("stale diff")
	}
}
