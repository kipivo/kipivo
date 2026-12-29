//go:build e2e

package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func documentAnswer(w http.ResponseWriter, text string) {
	w.Header().Set("Content-Type", "text/event-stream")
	send := func(delta map[string]string, finish any) {
		_, _ = io.WriteString(w, "data: ")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "fixture", "model": "sample", "object": "chat.completion.chunk", "created": 1,
			"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
		})
		_, _ = io.WriteString(w, "\n")
	}
	send(map[string]string{"role": "assistant", "content": text}, nil)
	send(map[string]string{}, "stop")
	_, _ = io.WriteString(w, "data: [DONE]\n\n")
}

// Exercise the built-in Rust connection through the real WebView. A probe
// must never include any conversation or tools.
func TestNativeConnection(t *testing.T) {
	check(t, os.MkdirAll(fixtureFolder, 0700))
	var calls atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct{ Role, Content string }
			Tools    []json.RawMessage
		}
		if r.URL.Path != "/v1/chat/completions" || json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req) != nil || len(req.Messages) == 0 {
			t.Error("unexpected provider request")
			http.Error(w, "bad request", 400)
			return
		}
		last := req.Messages[len(req.Messages)-1]
		for _, tool := range req.Tools {
			if strings.Contains(string(tool), "web_search") {
				t.Error("disabled web search was offered to the model")
			}
		}
		switch calls.Add(1) {
		case 1:
			if len(req.Tools) != 0 || len(req.Messages) != 1 || last.Content != "Reply OK." {
				t.Error("probe included extra data")
			}
			documentAnswer(w, "OK")
		case 2:
			if len(req.Tools) == 0 || last.Content != "First question" {
				t.Error("missing tools or prompt")
			}
			documentAnswer(w, "Native reply")
		case 3:
			if len(req.Messages) != 4 || req.Messages[2].Role != "assistant" || req.Messages[2].Content != "Native reply" || last.Content != "Second question" {
				t.Error("lost conversation context")
			}
			documentAnswer(w, "Native follow-up")
		default:
			t.Error("unexpected replay")
			http.Error(w, "unexpected request", 400)
		}
	}))
	defer model.Close()
	v := view{t, testWindow}
	v.chooseLocal()
	v.w.SetSize(1180, 760)
	v.click("[data-test=project]")
	v.wait("project ready", `document.querySelector(".file-explorer")`)
	v.click("[data-test=model]")
	v.wait("connection editor", `document.querySelector("input[name=model]")`)
	v.fill("input[name=name]", "Local connection")
	v.fill("input[name=model]", "sample")
	v.fill("input[name=baseUrl]", model.URL+"/v1")
	v.wait("search enabled for a new connection", `document.querySelector("[data-test=model-web-search]")?.ariaChecked==="true"`)
	v.click("[data-test=model-web-search]")
	v.wait("search can be disabled per connection", `document.querySelector("[data-test=model-web-search]")?.ariaChecked==="false"`)
	v.click(".advanced-model-options summary")
	v.wait("built-in provider protocol", `document.querySelector("select[name=api]")?.value==="openai-completions" && !document.querySelector("select[name=engine]")`)
	v.click("dialog form .buttons .secondary")
	v.wait("successful probe", `document.querySelector("dialog form .footnote[role=status]")?.textContent.includes("ms")`)
	v.click("dialog button[type=submit]")
	v.wait("Provider selected", `!document.querySelector("dialog")&&document.querySelector(".model").textContent.includes("Local connection")`)
	for i, question := range []string{"First question", "Second question"} {
		v.fill("[data-test=prompt]", question)
		v.click("[data-test=send]")
		v.wait("native completion", `!document.querySelector(".stop")&&document.querySelectorAll(".messages .markdown")[`+strconv.Itoa(i)+`]?.textContent.includes("Native")`)
	}
	if calls.Load() != 3 {
		t.Fatalf("unexpected calls %d", calls.Load())
	}
	v.click("[data-test=settings]")
	v.wait("saved connection retained search setting", `document.querySelector("[data-test=model-web-search]")?.ariaChecked==="false"`)
	v.click("[data-panel=account]")
	v.wait("local profile sees disabled search", `document.querySelector("[data-test=web-search-disabled]") && !document.querySelector("[data-test=web-search-direct]")`)

	// Saving a synthetic key must only change local configuration. Do not
	// probe the preset or submit a turn to the real DeepSeek service.
	v.click("[data-panel=models]")
	v.click(".profile-list button")
	v.click("[data-preset=deepseek]")
	v.wait("official preset", `document.querySelector("input[name=baseUrl]")?.value==="https://api.deepseek.com/v1" && document.querySelector("input[name=model]")?.value==="deepseek-flash" && document.querySelector("[data-test=model-web-search]")?.ariaChecked==="true"`)
	v.fill("input[name=apiKey]", "fixture-local-only")
	v.click("dialog button[type=submit]")
	v.wait("DeepSeek selected", `!document.querySelector("dialog") && document.querySelector(".model")?.textContent.includes("DeepSeek")`)
	v.click("[data-test=settings]")
	v.click("[data-panel=account]")
	v.wait("local profile can search directly", `document.querySelector("[data-test=web-search-direct]")?.textContent.includes("DeepSeek") && !document.querySelector("[data-test=web-search-disabled],.web-search-key-form")`)
	for _, locale := range []struct{ lang, query, title, count string }{
		{"en", "line counts", "Local setup", "2 saved"},
		{"zh-CN", "增删行", "本机配置", "已保存 2 个"},
	} {
		v.click("[data-panel=appearance]")
		v.wait("language settings", `document.querySelector(".line select")`)
		v.fill(".line select", locale.lang)
		v.wait("localized settings", `document.documentElement.lang===`+quote(locale.lang))
		v.fill(".settings-search input", locale.query)
		v.wait("local setup search result", `document.querySelector(".settings-hits button")?.textContent===`+quote(locale.title))
		v.inputKey(".settings-search input", "Enter")
		v.wait("saved connections without build details", `(() => {
			const setup = document.querySelector("[data-setting=localSetup].search-focus")
			return setup?.querySelector(".tabular")?.textContent===`+quote(locale.count)+` &&
				!/\d+\.\d+\.\d+|kipivo-core/i.test(setup.textContent)
		})()`)
		v.fill(".settings-search input", "")
	}
	v.click("dialog .modal-head button")
	v.transferLocalData()
}

// Saving a template does not start a task or contact the selected model.
// Copying a chat and moving a template each require a separate choice.
func (v view) transferLocalData() {
	v.t.Helper()
	v.click("[data-test=history]")
	v.wait("local chat saved", `document.querySelector("[data-test=history]")?.ariaChecked==="true"`)
	v.click("[data-test=tasks]")
	v.click("[data-test=tab-templates]")
	v.click("[data-test=new-template]")
	v.wait("local template editor", `document.querySelector("[name=goal]") && !document.querySelector("[name=provider]")`)
	v.fill("[name=title]", "Local notes")
	v.fill("[name=goal]", "Summarize my notes")
	v.click("[data-test=run-task]")
	v.wait("local template saved", `document.querySelector("[data-test=saved-template]")?.textContent.includes("Local notes")`)
	v.click("dialog .modal-head button")
	v.click("[data-test=settings]")
	v.click("[data-panel=account]")
	v.click("[data-test=signin]")
	v.wait("local transfers offered, not automatic", `document.querySelector("[data-test=import-history]") && document.querySelector("[data-test=move-tasks]") &&
		document.querySelector("[data-test=history]")?.ariaChecked==="false" && !document.querySelector(".recent-project,.pair")`)
	v.capture("identity-transfers")
	v.click("[data-test=import-history]")
	v.wait("history copied, tasks still local", `document.querySelector("[data-test=history]")?.ariaChecked==="true" && document.querySelector(".recent-project")?.textContent.includes("sample-project") &&
		!document.querySelector("[data-test=import-history]") && document.querySelector("[data-test=move-tasks]")`)
	v.click("[data-test=move-tasks]")
	v.wait("both transfers complete", `document.querySelector("[data-test=signout]") && !document.querySelector("[data-test=import-history],[data-test=move-tasks]")`)
	v.click("dialog .modal-head button")
	v.click(".recent-project")
	v.wait("imported conversation available", `[...document.querySelectorAll(".chat-row")].some(row=>row.textContent.includes("First question"))`)
	v.click("[data-test=tasks]")
	v.click("[data-test=tab-templates]")
	v.wait("moved template available to the account", `document.querySelector("[data-test=saved-template]")?.textContent.includes("Local notes")`)
	v.click("dialog .modal-head button")
}

func (v view) inputKey(selector, key string) {
	v.t.Helper()
	v.eval(`(()=>{const input=document.querySelector(` + quote(selector) + `);input.focus();input.dispatchEvent(new KeyboardEvent("keydown",{key:` + quote(key) + `,cancelable:true,bubbles:true}));return true})()`)
}

// Reproduce a file changing while selected and a failed delivery. The model
// must receive only the new, explicitly selected line on both attempts.
func TestDocumentRecovery(t *testing.T) {
	folder := filepath.Join(fixtureFolder, "Receipts")
	check(t, os.MkdirAll(folder, 0700))
	file := filepath.Join(folder, "budget.csv")
	check(t, os.WriteFile(file, []byte("Item,Price\nHotel,1244\nTrain,2120\n"), 0600))
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "checklist.md"), []byte("> - [x] Quoted task\n\n- [ ] Plain task\n\n```\n- [x] code\n```\n"), 0600))
	check(t, os.WriteFile(filepath.Join(fixtureFolder, ".gitignore"), []byte("long.txt\n"), 0600))
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "long.txt"), []byte("Details\n"+strings.Repeat("label,", 18000)), 0600))
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "private.txt"), []byte("Original text\n"), 0600))
	var calls atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct{ Content json.RawMessage }
		}
		if r.URL.Path != "/v1/chat/completions" || json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body) != nil || len(body.Messages) == 0 {
			t.Error("unexpected recovery request")
			http.Error(w, "bad request", 400)
			return
		}
		last := string(body.Messages[len(body.Messages)-1].Content)
		if !strings.Contains(last, "Explain this row") || !strings.Contains(last, "Hotel,1244") || strings.Contains(last, "4098") || strings.Contains(last, "2120") || strings.Contains(last, "Next draft") {
			t.Error("mistaken selection or unrelated draft sent")
		}
		if calls.Add(1) == 1 {
			http.Error(w, "intentional interruption", 400)
			return
		}
		documentAnswer(w, "Retried")
	}))
	defer model.Close()
	v := view{t, testWindow}
	v.chooseLocal()
	v.w.SetSize(1180, 760)
	v.click("[data-test=project]")
	v.privateFileSwitch()
	v.forgetHistoryWithUnsavedWork()
	v.click(".file-row[aria-expanded=false]")
	v.click(".explorer-list .explorer-list .file-row")
	v.click(".file-table tbody tr:last-child input")
	v.fill(".table-tools input", "Hotel")
	v.wait("hidden selection disclosed", `document.querySelector(".file-foot button")&&!document.querySelector(".file-table :checked")`)
	v.click(".file-foot button")
	v.wait("show selected records", `document.querySelector(".file-table tbody tr:last-child input:checked")`)
	check(t, os.WriteFile(file, []byte("Item,Price\nHotel,1244\nOther,4098\n"), 0600))
	v.click(".file-document .file-tools button:last-child")
	v.wait("stale row blocked", `document.querySelector(".file-warning")&&document.querySelector(".file-bottom .secondary").disabled`)
	v.click(".file-document .file-modes button:nth-child(2)")
	v.click("[data-source-line='2'] button")
	v.click(".file-document .file-modes button:first-child")
	v.wait("no revived records", `document.querySelector(".file-table")&&!document.querySelector(".file-table :checked")`)
	// Type in the same turn as the click, before the host can return the quote size.
	v.eval(`(() => {
		document.querySelector(".file-bottom .secondary").click()
		const prompt = document.querySelector("[data-test=prompt]")
		Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(prompt, "Explain this row")
		prompt.dispatchEvent(new Event("input", {bubbles:true}))
		return true
	})()`)
	v.wait("new line and concurrent typing", `document.querySelector(".file-chip")?.textContent.includes("budget.csv:2") && document.querySelector("[data-test=prompt]").value === "Explain this row"`)
	v.click("[data-test=history]")
	v.wait("history on", `document.querySelector("[data-test=history]").ariaChecked==="true"`)
	v.click("[data-test=new-chat]")
	v.wait("pending chat", `document.querySelector(".draft-row")`)
	v.fill("[data-test=prompt]", "Still editing")
	v.click("[data-test=history]")
	v.wait("local drafts survive history removal", `document.querySelector("[data-test=history]").ariaChecked==="false"&&document.querySelector("[data-test=prompt]").value==="Still editing"&&document.querySelector(".draft-row")`)
	v.click(".draft-row .chat-link")
	v.wait("restored row", `document.querySelector(".file-chip")&&document.querySelector("[data-test=prompt]").value==="Explain this row"`)
	v.click("[data-test=model]")
	v.wait("connection editor", `document.querySelector("input[name=model]")`)
	v.fill("input[name=name]", "Review")
	v.fill("input[name=model]", "sample")
	v.fill("input[name=baseUrl]", model.URL+"/v1")
	v.click("dialog button[type=submit]")
	v.wait("connection", `!document.querySelector("dialog")&&document.querySelector(".model").textContent.includes("Review")`)
	v.click("[data-test=send]")
	v.wait("failed reply", `document.querySelector(".pair .answer .error")&&!document.querySelector(".stop")`)
	v.fill("[data-test=prompt]", "Next draft")
	v.click(".pair .answer-actions button:last-child")
	v.wait("retry retained the new draft", `document.querySelector(".messages .markdown")?.textContent.includes("Retried")&&!document.querySelector(".stop")&&document.querySelector("[data-test=prompt]").value==="Next draft"`)
	v.click(".file-bottom .secondary")
	v.wait("new reference", `document.querySelector(".file-chip")`)
	v.fill("[data-test=prompt]", "/schedule read tomorrow")
	v.click("[data-test=send]")
	v.wait("scheduling with attachments stays local", `/移除附件|Remove attached files/.test(document.querySelector(".notice")?.textContent ?? "") && document.querySelector(".file-chip") && document.querySelector("[data-test=prompt]").value==="/schedule read tomorrow" && !document.querySelector(".stop")`)
	v.fill("[data-test=prompt]", "Next draft")
	v.click(".pair .user-actions button:last-child")
	v.click(".draft-options button:first-child")
	v.wait("cancel reuse", `!document.querySelector("dialog")&&document.querySelector(".file-chip")&&document.querySelector("[data-test=prompt]").value==="Next draft"`)
	v.click(".pair .user-actions button:last-child")
	v.click("[data-test=append-draft]")
	v.wait("append retains attachments", `document.querySelector(".file-chip")&&document.querySelector("[data-test=prompt]").value==="Next draft\nExplain this row"`)
	v.click(".pair .user-actions button:last-child")
	v.click("[data-test=replace-draft]")
	v.wait("replace clears old attachments", `!document.querySelector(".file-chip")&&document.querySelector("[data-test=prompt]").value==="Explain this row"`)
	v.click(".file-document .file-tools button:first-child")
	v.fill(".file-search input", "label,")
	v.click("[data-test=file-mode-content]")
	v.wait("dense ignored document visible", `document.querySelector(".file-scope input:checked")&&document.querySelector(".file-excerpt")?.textContent.includes("label,")`)
	v.click(".file-scope input")
	v.wait("ignore respected", `!document.querySelector(".file-scope input:checked")&&!document.querySelector(".file-excerpt")&&document.querySelector(".file-page .file-empty:not([role=status])")`)
	v.click(".file-scope input")
	v.click(".file-explorer .file-row")
	v.wait("selected dense line", `document.querySelector("[data-source-line='2'][data-selected=true]")`)
	v.click(".file-bottom .secondary")
	v.wait("oversized reference refused, exact cost displayed", `/\d{4,}/.test(document.querySelector(".file-warning")?.textContent??"")&&!document.querySelector(".file-chip")&&document.querySelector("[data-test=prompt]").value==="Explain this row"`)
	v.click("[data-source-line='1'] button")
	v.click(".file-bottom .secondary")
	v.wait("smaller selection fits", `document.querySelector(".file-chip")?.textContent.includes("long.txt:1")&&!document.querySelector(".file-warning")`)
	v.click(".file-chip button:last-child")
	v.click(".file-document .file-tools button:first-child")
	v.click("[data-test=file-mode-name]")
	v.fill(".file-search input", "checklist")
	v.click(".file-row[title='checklist.md']")
	v.wait("quoted task checked, code fence ignored", `document.querySelector(".file-markdown blockquote input:checked")&&document.querySelectorAll(".file-markdown input").length===2&&document.querySelector(".file-markdown pre")?.textContent.includes("[x] code")`)
	v.click(".file-markdown blockquote input")
	v.wait("quoted task updated", `document.querySelector(".file-markdown blockquote input:not(:checked)")&&document.querySelector(".file-bottom .primary")`)
	if calls.Load() != 2 {
		t.Fatal("unexpected model requests", calls.Load())
	}
	v.localToolReplacement()
}

func (v view) choosePrivateProject(folder string) {
	v.t.Helper()
	projectPicks <- folder
	v.click("[data-test=project]")
	select {
	case path := <-switchPrompts:
		if path != folder {
			v.t.Fatal("confirmed a different project")
		}
	case <-time.After(5 * time.Second):
		v.t.Fatal("missing private edit confirmation")
	}
}

// With no messages and no composer draft, only the unsaved document can
// trigger the native confirmation. Test both responses and revisit the file.
func (v view) privateFileSwitch() {
	v.t.Helper()
	v.click(".file-row[title='private.txt']")
	v.click(".file-document .file-modes button:last-child")
	v.wait("edit original", `document.querySelector(".file-editor")?.value==="Original text\n"`)
	v.fill(".file-editor", "Unsent private edit")
	v.wait("dirty file only", `document.querySelector(".file-bottom .primary")&&!document.querySelector(".file-chip")`)
	root := filepath.Dir(fixtureFolder)
	cancel, away := filepath.Join(root, "switch-cancel"), filepath.Join(root, "switch-away")
	check(v.t, os.Mkdir(cancel, 0700))
	check(v.t, os.Mkdir(away, 0700))
	pages := filepath.Join(away, "pages")
	check(v.t, os.Mkdir(pages, 0700))
	for i := range 101 {
		check(v.t, os.WriteFile(filepath.Join(pages, strconv.Itoa(1000+i)+".txt"), nil, 0600))
	}
	csv := filepath.Join(away, "records.csv")
	check(v.t, os.WriteFile(csv, []byte("Title,Count\n"+strings.Repeat("Item,12\n", 12)+"Other,13\n"), 0600))
	v.choosePrivateProject(cancel)
	v.wait("cancel retains edit", `!document.querySelector("[data-test=project]").disabled&&document.querySelector(".file-editor")?.value==="Unsent private edit"`)
	v.choosePrivateProject(away)
	v.wait("confirmed new project", `document.querySelector("[data-test=project]").textContent.includes("switch-away")&&!document.querySelector(".file-editor")`)
	v.directoryPages(pages)
	v.csvReferenceLimit(csv)
	v.click("[data-test=project]")
	v.click(".file-row[title='private.txt']")
	v.click(".file-document .file-modes button:last-child")
	v.wait("private edit discarded", `document.querySelector(".file-editor")?.value==="Original text\n"&&!document.querySelector(".file-bottom .primary")`)
	v.click(".file-document .file-tools button:first-child")
}

// Deleting saved chats must not silently discard another project's unsent
// work. Once revisited, that work follows the usual private-switch rules.
func (v view) forgetHistoryWithUnsavedWork() {
	v.t.Helper()
	root := filepath.Dir(fixtureFolder)
	away := filepath.Join(root, "switch-away")
	v.click("[data-test=history]")
	v.wait("history enabled before leaving project", `document.querySelector("[data-test=history]").ariaChecked==="true"`)
	manifest := localManifest(v.t, testProfile(root))
	v.click(".file-row[title='private.txt']")
	v.click(".file-document .file-modes button:last-child")
	v.wait("original document ready", `document.querySelector(".file-editor")?.value==="Original text\n"`)
	v.fill(".file-editor", "Uncommitted edit")
	v.fill("[data-test=prompt]", "Unsent question")
	v.wait("both edits pending", `document.querySelector(".file-bottom .primary")&&document.querySelector("[data-test=prompt]").value==="Unsent question"`)
	projectPicks <- away
	v.click("[data-test=project]")
	v.wait("edits isolated by project", `document.querySelector("[data-test=project]").textContent.includes("switch-away")&&!document.querySelector(".draft-row,.file-editor")&&!document.querySelector("[data-test=prompt]").value`)
	if _, err := os.Stat(manifest); err != nil {
		v.t.Fatal("history manifest missing before deletion")
	}
	v.click("[data-test=settings]")
	v.click("[data-panel=data]")
	v.w.SetSize(660, 530)
	v.wait("history controls fit narrow settings", `innerWidth<=680&&document.querySelector("[data-setting=history] .danger-text")&&[...document.querySelectorAll("[data-setting=history],.modal-body")].every(n=>n.scrollWidth<=n.clientWidth+1)`)
	v.wait("local setup fits narrow settings", `(() => {
		const rows = document.querySelectorAll("[data-setting=localSetup] .settings-row")
		return rows.length===2 && [...rows].every(row=>row.scrollWidth<=row.clientWidth+1)
	})()`)
	v.w.SetSize(1180, 760)
	v.wait("full settings", `innerWidth>1000`)
	v.click("[data-setting=history] .danger-text")
	v.wait("history removed in other project", `document.querySelector("[data-test=history]").ariaChecked==="false"`)
	v.click("dialog .modal-head button")
	if _, err := os.Stat(manifest); !os.IsNotExist(err) {
		v.t.Fatal("history manifest survived deletion")
	}
	v.click("[data-test=project]")
	v.wait("unsent draft recovered after deleting history", `document.querySelector(".draft-row")?.textContent.includes("Unsent question")`)
	v.click(".draft-row .chat-link")
	v.wait("unsent draft restored", `document.querySelector("[data-test=prompt]").value==="Unsent question"`)
	v.click(".file-row[title='private.txt']")
	v.click(".file-document .file-modes button:last-child")
	v.wait("unsaved edit recovered after deleting history", `document.querySelector(".file-editor")?.value==="Uncommitted edit"&&document.querySelector(".file-bottom .primary")`)
	data, err := os.ReadFile(filepath.Join(fixtureFolder, "private.txt"))
	check(v.t, err)
	if string(data) != "Original text\n" {
		v.t.Fatal("unsaved edit written to disk")
	}
	v.choosePrivateProject(away)
	v.wait("confirmed discard after recovery", `document.querySelector("[data-test=project]").textContent.includes("switch-away")`)
	v.click("[data-test=project]")
	v.click(".file-row[title='private.txt']")
	v.click(".file-document .file-modes button:last-child")
	v.wait("confirmed discard clears only departing work", `document.querySelector(".file-editor")?.value==="Original text\n"&&!document.querySelector(".draft-row,.file-bottom .primary")&&!document.querySelector("[data-test=prompt]").value`)
	if _, err := os.Stat(manifest); !os.IsNotExist(err) {
		v.t.Fatal("private project switch recreated saved history")
	}
	// Returning to the same local profile and folder after sign-in must not restore
	// unsaved work from an earlier account epoch.
	v.fill(".file-editor", "Local edit")
	v.fill("[data-test=prompt]", "Local draft")
	v.wait("local changes pending", `document.querySelector(".file-bottom .primary")&&document.querySelector("[data-test=prompt]").value==="Local draft"`)
	v.click("[data-test=settings]")
	v.click("[data-panel=account]")
	v.click("[data-test=signin]")
	v.wait("signed-in workspace isolated", `document.querySelector("[data-test=viewer]")?.textContent==="Ada"&&!document.querySelector(".draft-row,.file-editor")&&!document.querySelector("[data-test=prompt]").value`)
	v.click("[data-test=signout]")
	v.chooseLocal()
	v.wait("local history stays off", `document.querySelector("[data-test=history]").ariaChecked==="false"`)
	v.click("[data-test=project]")
	v.click(".file-row[title='private.txt']")
	v.click(".file-document .file-modes button:last-child")
	v.wait("local work cleared across accounts", `document.querySelector(".file-editor")?.value==="Original text\n"&&!document.querySelector(".draft-row,.file-bottom .primary")&&!document.querySelector("[data-test=prompt]").value`)
	v.click(".file-document .file-tools button:first-child")
}

func (v view) directoryPages(pages string) {
	v.t.Helper()
	const folder = ".file-row[title='pages']"
	const rows = `Array.from(document.querySelectorAll(".explorer-list .explorer-list .file-row"), row => row.title)`
	v.click(folder)
	v.wait("first 100 files", rows+`.length === 100 && !!document.querySelector(".file-more")`)
	v.click(".file-more")
	v.wait("continuation appends exactly once in order", `(() => {
		const files = `+rows+`
		return !document.querySelector(".file-more") && files.length === 101 &&
		  files.every((path, i) => path === "pages/" + (1000 + i) + ".txt")
	})()`)
	v.click(folder)
	added := filepath.Join(pages, "0000.txt")
	for _, insert := range []bool{true, false} {
		v.click(folder)
		v.wait("new first page", rows+`.length === 100 && !!document.querySelector(".file-more")`)
		if insert {
			check(v.t, os.WriteFile(added, nil, 0600))
		} else {
			check(v.t, os.Remove(added))
		}
		v.click(".file-more")
		v.wait("reloaded prefix after directory change", `(() => {
			const files = `+rows+`
			const expected = Array.from({length:101}, (_,i) => "pages/" + (1000+i) + ".txt")
			if (`+strconv.FormatBool(insert)+`) expected.unshift("pages/0000.txt")
			return !document.querySelector(".file-more") && files.length === expected.length &&
				files.every((path, i) => path === expected[i])
		})()`)
		v.click(folder)
	}
}

func (v view) csvReferenceLimit(file string) {
	v.t.Helper()
	v.click(".file-row[title='records.csv']")
	for i := 1; i <= 12; i++ {
		v.click(".file-table tbody tr:nth-child(" + strconv.Itoa(i) + ") input")
	}
	v.wait("only unselected records disabled", `document.querySelectorAll(".file-table :checked:enabled").length===12&&document.querySelector(".file-table tbody tr:last-child input:disabled")&&document.querySelector(".file-foot[role=status]")?.textContent.includes("12")`)
	v.fill(".table-tools input", "Other")
	v.wait("filtered selection still counts", `document.querySelectorAll(".file-table tbody tr").length===1&&document.querySelector(".file-table tbody input:disabled")&&document.querySelector(".file-foot button")`)
	v.click(".file-foot button")
	v.click(".file-table tbody tr:nth-child(12) input")
	v.click(".file-table tbody tr:last-child input")
	check(v.t, os.WriteFile(file, []byte("Title,Count\nReplacement,1\n"), 0600))
	v.click(".file-bottom .secondary")
	v.wait("stale attachment error stays in the document", `document.querySelector(".file-document .file-warning[role=alert]")&&!document.querySelector(".notice,.file-chip")`)
}

func (v view) localToolReplacement() {
	v.t.Helper()
	program := filepath.Join(filepath.Dir(fixtureFolder), "test-codex")
	check(v.t, os.WriteFile(program, []byte("fixture only"), 0700))
	v.click("[data-test=settings]")
	v.click("[data-panel=agent]")
	v.wait("tools ready", `document.querySelector("[data-test=refresh-tools]:enabled")`)
	v.eval(`(() => {
		const section = document.querySelector(".settings-sections")
		const observer = new MutationObserver(() => {
			if (section.ariaBusy !== "true") return
			observer.disconnect()
			section.dataset.navigation = String(!!document.querySelector("[data-panel=appearance]:enabled") &&
				!!document.querySelector(".modal-close:enabled") &&
				!!section.querySelector("[data-test=refresh-tools]:disabled"))
		})
		observer.observe(section, {attributes:true,attributeFilter:["aria-busy"]})
		return true
	})()`)
	v.click("[data-test=refresh-tools]")
	v.wait("navigation stays available while scanning", `document.querySelector('.settings-sections[data-navigation="true"][aria-busy="false"]')`)
	v.click("[data-test=codex-tool] [role=switch]")
	v.click("[data-test=use-codex]")
	v.wait("selected tool", `!document.querySelector("dialog")&&document.querySelector(".model").textContent.includes("Codex CLI")`)
	check(v.t, os.Rename(program, program+".old"))
	check(v.t, os.WriteFile(program, []byte("upgraded fixture only"), 0700))
	v.click("[data-test=settings]")
	v.click("[data-panel=agent]")
	v.wait("upgrade disables chat and offers reconnect", `document.querySelector("[data-test=reconnect-codex]")&&!document.querySelector(".model").textContent.includes("Codex CLI")&&!document.querySelector("[data-test=use-codex]")`)
	v.w.SetSize(660, 530)
	v.wait("reconnect controls fit", `innerWidth<=680&&[...document.querySelectorAll(".local-tool, .modal-body")].every(n=>n.scrollWidth<=n.clientWidth+1)`)
	v.click("[data-test=reconnect-codex]")
	v.wait("replacement available after confirmation", `document.querySelector("[data-test=codex-tool] [role=switch]")?.ariaChecked==="true"&&!document.querySelector("[data-test=reconnect-codex]")`)
}

// This suite runs in its own profile, with no Git repository until the final
// review. The loopback model asserts exactly what got past the native bridge.
func TestProjectDocuments(t *testing.T) {
	r, err := testRuntime()
	check(t, err)
	r.Profile = testProfile(filepath.Dir(fixtureFolder))
	folder := filepath.Join(fixtureFolder, "Receipts")
	check(t, os.MkdirAll(folder, 0700))
	file := filepath.Join(folder, "budget.csv")
	const budget = "\ufeffItem,Amount\r\nVenue,1830\r\n\"Train,\r\nreturn\",1100\r\n"
	check(t, os.WriteFile(file, []byte(budget), 0600))
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "private.pem"), []byte("train-secret"), 0600))
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "checklist.md"), []byte("- [ ] Pack\n"), 0600))
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "review.txt"), []byte("first\nsecond\n"), 0600))
	var requests atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
		}
		if r.URL.Path != "/v1/chat/completions" || json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body) != nil || len(body.Messages) == 0 {
			t.Error("unexpected documents request")
			http.Error(w, "bad request", 400)
			return
		}
		latest := string(body.Messages[len(body.Messages)-1].Content)
		switch requests.Add(1) {
		case 1:
			if !strings.Contains(latest, "Train,") || !strings.Contains(latest, "1080") || !strings.Contains(latest, "Item,Amount") || strings.Contains(latest, "1830") || strings.Contains(latest, "train-secret") {
				t.Error("wrong CSV record or private content sent")
			}
		case 2:
			if !strings.Contains(latest, "new one") || !strings.Contains(latest, "new two") || !strings.Contains(latest, "first note") || !strings.Contains(latest, "second note") {
				t.Error("missing reviewed lines or feedback")
			}
		default:
			t.Error("unexpected automatic submission")
		}
		documentAnswer(w, "Selection received")
	}))
	defer model.Close()
	v := view{t, testWindow}
	v.chooseLocal()
	v.w.SetSize(1180, 760)
	v.click("[data-test=project]")
	v.wait("plain project and no private file", `document.querySelector(".file-page .section-heading svg")&&document.querySelector(".file-row[aria-expanded=false]")&&!document.querySelector(".file-page").textContent.includes("private.pem")`)
	v.click(".file-row[aria-expanded=false]")
	v.click(".explorer-list .explorer-list .file-row")
	v.wait("CSV columns and records", `document.querySelectorAll(".file-table tbody tr").length===2`)
	v.fill(".table-tools input", "Train")
	v.wait("filtered original", `document.querySelectorAll(".file-table tbody tr").length===1&&document.querySelector(".file-table").textContent.includes("1100")`)
	v.click(".file-table tbody td:last-child button")
	v.fill(".cell-edit textarea", "1080")
	v.click(".cell-edit button:last-child")
	v.click(".file-bottom .primary")
	v.wait("real staged edits", `document.querySelector(".diff-content")?.textContent.includes("1080")`)
	data, err := os.ReadFile(file)
	check(t, err)
	if string(data) != budget {
		t.Fatal("write before approval")
	}
	v.click("[data-test=save-file]")
	v.wait("saved filtered document", `!document.querySelector("dialog")&&document.querySelector(".file-table")?.textContent.includes("1080")&&document.querySelector(".file-bottom .icon")`)
	data, err = os.ReadFile(file)
	check(t, err)
	if string(data) != strings.Replace(budget, "1100", "1080", 1) {
		t.Fatal("non-target cells or line endings changed")
	}
	v.capture("files-budget")
	v.click(".file-table tbody input")
	v.click(".file-bottom .secondary")
	v.wait("record maps to physical lines", `document.querySelector(".file-chip")?.textContent.includes("budget.csv:3–4")&&!document.querySelector(".pair")`)
	v.fill("[data-test=prompt]", "Budget question")
	v.click("[data-test=new-chat]")
	v.wait("first unsent chat", `document.querySelector(".draft-row")&&!document.querySelector(".file-chip")&&document.querySelector("[data-test=prompt]").value===""`)
	v.click(".draft-row .delete")
	v.click("dialog .buttons .secondary")
	v.wait("cancel discard retains draft", `!document.querySelector("dialog") && document.querySelector(".draft-row .chat-link").textContent.includes("Budget question")`)
	v.click(".draft-row .chat-link")
	v.wait("recover draft with reference", `document.querySelector(".file-chip")&&document.querySelector("[data-test=prompt]").value==="Budget question"`)
	v.click("[data-test=model]")
	v.wait("provider editor", `document.querySelector("input[name=model]")`)
	v.fill("input[name=name]", "Documents fixture")
	v.fill("input[name=model]", "sample")
	v.fill("input[name=baseUrl]", model.URL+"/v1")
	v.click("dialog button[type=submit]")
	v.wait("document model", `!document.querySelector("dialog")&&document.querySelector(".model").textContent.includes("Documents fixture")`)
	v.wait("model setup keeps draft", `document.querySelector(".file-chip")&&document.querySelector("[data-test=prompt]").value==="Budget question"`)
	v.click("[data-test=send]")
	v.wait("actual record sent", `document.querySelector(".messages .markdown")?.textContent.includes("Selection received")&&!document.querySelector(".bubble")?.textContent.includes("1080")&&!document.querySelector(".stop")`)
	if requests.Load() != 1 {
		t.Fatal("missing request")
	}
	v.click("[data-test=tasks]")
	v.wait("one-off task samples", `document.querySelectorAll(".task-empty .task-actions button").length===4`)
	v.click(".task-empty .task-actions button")
	v.wait("editable sample in an ordinary folder", `document.querySelector("[name=goal]")?.value && document.querySelector("[name=repeat]")?.value==="once" && !document.querySelector("[data-test=task-worktree]")`)
	v.click("[data-test=cancel-draft]")
	v.click("dialog .modal-head button")
	v.wait("sample never started", `!document.querySelector("dialog")&&!document.querySelector(".task-item")`)
	v.eval(`document.querySelector("[data-test=prompt]").focus()`)
	v.fill("[data-test=prompt]", "Next @bud")
	v.wait("mention candidate", `document.querySelector(".mention-menu button")?.textContent.includes("budget.csv")`)
	v.inputKey("[data-test=prompt]", "Enter")
	v.wait("enter attaches only", `document.querySelector(".file-chip")&&document.querySelector("[data-test=prompt]").value==="Next "&&!document.querySelector(".stop")`)
	v.eval(`document.querySelector("[data-test=prompt]").setSelectionRange(2,2)`)
	v.click("[data-test=new-chat]")
	v.wait("other chat", `document.querySelector(".welcome")&&!document.querySelector(".file-chip")`)
	v.click(".chat-row:last-child .chat-link")
	v.wait("recover text, reference and caret", `document.querySelector("[data-test=prompt]").value==="Next "&&document.querySelector("[data-test=prompt]").selectionStart===2&&document.querySelector(".file-chip")`)
	v.click(".file-chip button:last-child")
	v.documentsSearch()
	v.documentEdits(file)
	v.documentNotes()
	if requests.Load() != 1 {
		t.Fatal("review automatically sent")
	}
	v.click("[data-test=send]")
	v.wait("review sent once", `document.querySelectorAll(".messages .markdown").length===2&&!document.querySelector(".stop,.pair .answer .error")`)
	if requests.Load() != 2 {
		t.Fatal("review request missing")
	}
}

func (v view) documentsSearch() {
	v.t.Helper()
	v.w.SetSize(660, 530)
	v.wait("compact project", `innerWidth<=680&&!document.querySelector(".inspector-panel")&&document.querySelector("header").scrollWidth<=document.querySelector("header").clientWidth+1`)
	v.click(".sidebar-top button")
	v.wait("sidebar collapsed", `!document.querySelector(".search input")`)
	v.eval(`window.dispatchEvent(new KeyboardEvent("keydown",{key:"F",code:"KeyF",metaKey:true,shiftKey:true,cancelable:true,bubbles:true}))`)
	v.wait("global shortcut restores sidebar", `document.activeElement.matches(".search input")`)
	v.fill(".search input", "Train,")
	v.wait("search inside project", `document.querySelector(".global-hit")?.textContent.includes("budget.csv:3")`)
	v.inputKey(".search input", "Enter")
	v.wait("open narrow and highlight", `document.querySelector("dialog.inspector-drawer [data-source-line='3'] mark")?.textContent==="Train,"`)
	v.capture("files-drawer")
	v.click("[data-source-line='4'] button")
	v.click(".file-bottom .secondary")
	v.wait("attach only line 4", `!document.querySelector("dialog")&&document.querySelector(".file-chip")?.textContent.includes("budget.csv:4")`)
	v.click(".file-chip button:last-child")
	v.click("[data-test=files]")
	v.wait("selected source line survives closing", `document.querySelector("dialog.inspector-drawer [data-source-line='4'][data-selected=true]")`)
	v.click(".inspector-drawer .inspector-head > button")
	v.fill(".search input", "theme")
	v.wait("setting result", `document.querySelector(".global-hit")`)
	v.inputKey(".search input", "Enter")
	v.wait("highlight specific setting", `document.querySelector("dialog [data-setting=theme].search-focus .theme-cards")`)
	v.click("dialog .modal-head button")
	v.w.SetSize(1180, 760)
	v.wait("wide again", `innerWidth>1080&&document.querySelector(".file-document")`)
	v.fill(".search input", "Selection received")
	v.wait("find previous answer", `document.querySelector(".global-hit")?.textContent.includes("Selection received")`)
	v.inputKey(".search input", "Enter")
	v.wait("highlight message", `document.querySelector(".messages article.search-focus")`)
}

func (v view) documentEdits(file string) {
	t := v.t
	v.click(".file-document .file-tools button")
	v.fill(".file-search input", "return")
	v.click("[data-test=file-mode-content]")
	v.wait("full text line search", `document.querySelector(".file-excerpt")?.textContent.includes("1080")`)
	v.click(".file-explorer .file-row")
	v.wait("source position", `document.querySelector("[data-source-line='4'] mark")`)
	v.click(".file-document .file-tools button")
	if err := os.WriteFile(filepath.Join(fixtureFolder, "totals.ts"), []byte("// invoiceTotal\nexport function invoiceTotal() { return 18 }\ninvoiceTotal()\n"), 0600); err != nil {
		t.Fatal(err)
	}
	v.click("[data-test=file-mode-symbol]")
	v.fill(".file-search input", "invoicetot")
	v.wait("only the declaration", `document.querySelectorAll(".file-explorer .file-row").length===1 && document.querySelector(".file-excerpt")?.textContent.includes("function invoiceTotal") && !document.querySelector(".file-scope")`)
	v.click(".file-explorer .file-row[title='totals.ts']")
	v.wait("symbol jumps to its declaration", `document.querySelector("[data-source-line='2'][data-selected=true] mark")?.textContent==="invoiceTot"`)
	v.click(".file-document .file-tools button")
	v.click("[data-test=file-mode-name]")
	v.fill(".file-search input", "checklist")
	v.click(".file-explorer .file-row[title='checklist.md']")
	v.click(".file-markdown input[type=checkbox]")
	v.click(".file-bottom .primary")
	v.click("[data-test=save-file]")
	v.wait("manual Markdown save", `document.querySelector(".file-markdown input:checked")&&document.querySelector(".file-bottom .icon")`)
	v.click(".file-bottom .icon")
	v.wait("manual undo", `document.querySelector(".file-markdown input:not(:checked)")&&!document.querySelector(".file-bottom .icon")`)
	data, err := os.ReadFile(filepath.Join(fixtureFolder, "checklist.md"))
	check(t, err)
	if string(data) != "- [ ] Pack\n" {
		t.Fatal("manual undo lost Markdown")
	}
	v.click(".file-document .file-tools button")
	v.fill(".file-search input", "review")
	v.click(".file-explorer .file-row[title='review.txt']")
	v.click(".file-document .file-modes button:last-child")
	v.fill(".file-editor", "Saved text\n")
	v.click(".file-bottom .primary")
	v.click("[data-test=save-file]")
	v.wait("text refresh after save", `document.querySelector(".file-lines")?.textContent.includes("Saved text") && document.querySelector(".file-bottom .icon")`)
	data, err = os.ReadFile(filepath.Join(fixtureFolder, "review.txt"))
	check(t, err)
	if string(data) != "Saved text\n" {
		t.Fatal("manual text save did not reach disk")
	}
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "review.txt"), []byte("Newer edit\n"), 0600))
	v.click(".file-bottom .icon")
	v.wait("undo conflict stays in the file panel", `document.querySelector(".file-document .file-warning[role=alert]")&&!document.querySelector(".notice")`)
	current, err := os.ReadFile(filepath.Join(fixtureFolder, "review.txt"))
	check(t, err)
	if string(current) != "Newer edit\n" {
		t.Fatal("undo overwrote a concurrent edit")
	}
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "review.txt"), data, 0600))
	v.click(".file-bottom .icon")
	v.wait("text refresh after undo", `document.querySelector(".file-lines")?.textContent.includes("first") && !document.querySelector(".file-bottom .icon,.file-warning")`)
	v.click(".file-document .file-modes button:last-child")
	v.fill(".file-editor", "manual text")
	v.click(".file-bottom .primary")
	v.wait("manual preview", `document.querySelector(".diff-content")?.textContent.includes("manual text")`)
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "review.txt"), []byte("other writer\n"), 0600))
	v.click("[data-test=save-file]")
	v.wait("conflict retains text", `!document.querySelector("[data-test=save-file]")&&document.querySelector(".file-warning")&&document.querySelector(".file-editor").value==="manual text"`)
	data, err = os.ReadFile(filepath.Join(fixtureFolder, "review.txt"))
	check(t, err)
	if string(data) != "other writer\n" {
		t.Fatal("conflicting edit was overwritten")
	}
	v.click(".file-bottom .secondary")
	v.click("dialog .danger")
	v.wait("discarded conflict", `!document.querySelector("dialog")&&!document.querySelector(".file-editor")`)
	v.click(".file-document .file-tools button")
	v.fill(".file-search input", "budget")
	v.click(".file-explorer .file-row[title='Receipts/budget.csv']")
	v.click(".file-table tbody input")
	v.click(".file-bottom .secondary")
	// Wait for the host to validate and attach this version before changing it.
	v.wait("original budget attached", `document.querySelector(".file-chip")?.textContent.includes("budget.csv:2")`)
	check(t, os.WriteFile(file, []byte("replaced\n"), 0600))
	v.click("[data-test=send]")
	v.wait("stale reference refused", `document.querySelector(".notice")&&document.querySelector(".file-chip")&&document.querySelector("[data-test=prompt]").value==="Next "&&!document.querySelector(".stop")`)
	v.click(".file-chip button:first-child")
	v.click(".file-document .file-tools button:last-child")
	v.wait("stale lines cannot expand to the whole file", `document.querySelector(".file-warning button")&&document.querySelector(".file-bottom .secondary").disabled&&!document.querySelector("[data-source-line][data-selected=true]")`)
	v.click(".file-chip button:last-child")
}

func (v view) documentNotes() {
	t := v.t
	for _, args := range [][]string{{"init", "-q"}, {"add", "--all"}, {"-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "-qm", "Review"}} {
		cmd := exec.Command("/usr/bin/git", args...)
		cmd.Dir = fixtureFolder
		cmd.Env = []string{"HOME=" + filepath.Dir(fixtureFolder), "GIT_CONFIG_NOSYSTEM=1", "PATH=/usr/bin:/bin"}
		check(t, cmd.Run())
	}
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "checklist.md"), []byte("new one\n"), 0600))
	check(t, os.WriteFile(filepath.Join(fixtureFolder, "review.txt"), []byte("new two\n"), 0600))
	v.click("[data-test=changes]")
	for i, note := range []string{"first note", "second note"} {
		if i == 1 {
			v.click(".file-list button[title^='review.txt']")
			v.wait("second change", `document.querySelector(".diff-content")?.textContent.includes("+new two")`)
		}
		v.click(".diff-content .added .line-note")
		v.fill(".note-editor textarea", note)
		v.click("[data-test=note-add]")
		v.wait("note retained", `document.querySelector(".comment-shelf")?.textContent.includes(`+quote(note)+`)`)
	}
	v.capture("files-review")
	v.click("[data-test=notes-compose]")
	v.wait("one editable review", `!document.querySelector("dialog")&&document.querySelectorAll(".file-chip").length===2&&document.querySelector("[data-test=prompt]").value.includes("first note")&&document.querySelector("[data-test=prompt]").value.includes("second note")&&document.querySelector("[data-test=prompt]").value.startsWith("Next ")`)
}
