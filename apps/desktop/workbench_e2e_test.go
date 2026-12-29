//go:build e2e

package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// The first prompt has no worker events yet. Escape must use the host's
// started event and the same draft must remain usable at the same revision.
func (v view) retryCancelledApproval() {
	v.t.Helper()
	entered := make(chan struct{})
	pauseACPApproval <- entered
	v.fill(".composer textarea", "Synthetic test")
	v.click("[data-test=send]")
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		v.t.Fatal("missing initial ACP approval")
	}
	v.wait("stop before approval", `document.querySelector("[data-test=stop]")`)
	v.key("Escape", false)
	v.wait("cancelled approval restored draft", `document.querySelector(".composer textarea").value==="Synthetic test" && !document.querySelector(".pair") && document.querySelector("[data-test=send]")`)
	v.click("[data-test=send]")
}

func (v view) workbench() {
	t := v.t
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
			Tools []struct{ Function struct{ Name string } }
		}
		if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body) != nil || len(body.Messages) == 0 {
			http.Error(w, "invalid", 400)
			return
		}
		last := string(body.Messages[len(body.Messages)-1].Content)
		expected := readOnlyToolNames()
		answer := "Background result"
		if strings.Contains(last, "Propose edits only") {
			expected = append(expected, "propose_task", "lookup_command")
			answer = "```diff\n--- a/review.txt\n+++ b/review.txt\n@@ -1 +1 @@\n-before\n+approved\n```"
		}
		isolated := strings.Contains(last, "Edit in a separate copy")
		draft := strings.Contains(last, "Draft my reading reminder")
		proposed := strings.Contains(last, "Draft prepared, not scheduled")
		if draft || proposed {
			expected = append(expected, "propose_task", "lookup_command")
			answer = "Please review the draft"
		} else if isolated || body.Messages[len(body.Messages)-1].Role == "tool" {
			expected = append(expected, "edit", "write_file")
		}
		var names []string
		for _, tool := range body.Tools {
			names = append(names, tool.Function.Name)
		}
		slices.Sort(names)
		slices.Sort(expected)
		if !slices.Equal(names, expected) {
			t.Error("unexpected tool grant")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if isolated || draft {
			calls := []any{
				map[string]any{"index": 0, "id": "call_edit", "type": "function", "function": map[string]string{
					"name": "edit", "arguments": `{"path":"review.txt","before":"before","after":"isolated"}`,
				}},
				map[string]any{"index": 1, "id": "call_note", "type": "function", "function": map[string]string{
					"name": "write_file", "arguments": `{"path":"report.txt","text":"task note"}`,
				}},
			}
			if draft {
				calls = []any{map[string]any{"index": 0, "id": "call_draft", "type": "function", "function": map[string]string{
					"name": "propose_task", "arguments": `{"title":"Reading digest","goal":"Summarize recent notes","kind":"weekly","at":"10:30","weekdays":[1,5]}`,
				}}}
			}
			io.WriteString(w, "data: ")
			_ = json.NewEncoder(w).Encode(map[string]any{"model": "sample", "object": "chat.completion.chunk", "id": "f", "created": 1, "choices": []any{map[string]any{
				"index": 0, "delta": map[string]any{"role": "assistant", "tool_calls": calls}, "finish_reason": "tool_calls",
			}}})
			io.WriteString(w, "\ndata: [DONE]\n\n")
			return
		}
		io.WriteString(w, "data: ")
		_ = json.NewEncoder(w).Encode(map[string]any{"model": "sample", "object": "chat.completion.chunk", "id": "f", "created": 1, "choices": []any{map[string]any{"index": 0, "delta": map[string]any{"role": "assistant", "content": answer}, "finish_reason": "stop"}}})
		io.WriteString(w, "\ndata: [DONE]\n\n")
	}))
	defer server.Close()
	v.click("[data-test=history]")
	v.wait("history enabled", `document.querySelector("[data-test=history]").ariaChecked==="true"`)
	v.click("[data-test=settings]")
	// An external source opens the add-provider form directly.
	v.wait("new read only connection", `document.querySelector("input[name=name]").value===""`)
	v.fill("input[name=name]", "Read-only fixture")
	v.fill("input[name=model]", "sample")
	v.fill("input[name=baseUrl]", server.URL+"/v1")
	v.click("dialog button[type=submit]")
	v.wait("read only model", `!document.querySelector("dialog")&&document.querySelector(".model").textContent.includes("Read-only fixture")`)
	v.click("[data-test=permissions]")
	v.wait("work modes", `document.querySelectorAll("[role=menuitemradio]").length===3`)
	v.click(".work-mode-menu button[role=menuitemradio]:nth-child(2)")
	v.fill(".composer textarea", "Propose a patch")
	v.click("[data-test=send]")
	v.click("[data-test=proposal]")
	v.wait("patch preview", `document.querySelector(".diff-content")?.textContent.includes("+approved")`)
	v.capture("review")
	v.click(".review-wrap .secondary")
	v.wait("editor", `document.querySelector(".edit-patch")`)
	v.fill(".edit-patch", "--- a/review.txt\n+++ b/review.txt\n@@ -1 +1 @@\n-before\n+approved once\n")
	v.click(".review-wrap .primary")
	v.wait("updated patch", `document.querySelector(".diff-content")?.textContent.includes("+approved once")`)
	v.click(".review-wrap .primary")
	v.wait("accepted", `!document.querySelector("dialog")&&document.querySelector(".proposal").disabled&&!document.querySelector(".access-on")`)
	data, err := os.ReadFile(filepath.Join(fixtureFolder, "review.txt"))
	check(t, err)
	if string(data) != "approved once\n" {
		t.Fatal("reviewed edit was not applied")
	}
	v.click("[data-test=tasks]")
	v.click("[data-test=new-task]")
	v.wait("task form", `document.querySelector("input[name=title]")`)
	v.fill("input[name=title]", "Inspect this project")
	v.fill("textarea[name=goal]", "Describe the files")
	v.capture("task-form")
	v.click("[data-test=run-task]")
	v.wait("read-only task", `document.querySelector("[data-test=task-status]")?.dataset.state==="done"&&document.querySelector(".task-detail .markdown")?.textContent.includes("Background result")`)
	v.capture("tasks")
	v.click("[data-test=delete-task]")
	v.click("[data-test=confirm-task]")
	v.wait("task removed", `document.querySelector(".task-empty")`)
	v.planner()
	v.worktreeTask()
	v.click("dialog .modal-head button")
	v.focus()
	v.click("[data-test=terminal]")
	v.wait("shell", `document.querySelector(".terminal-dock .xterm textarea")`)
	v.wait("shell prompt", `document.querySelector(".terminal-dock .xterm-rows")?.textContent.trim()`)
	v.eval(`document.querySelector(".xterm textarea").dispatchEvent(new InputEvent("input",{data:"printf 'te%sal-ok\\n' rmin\r",inputType:"insertText",bubbles:true}))`)
	v.wait("real PTY output", `document.querySelector(".xterm-rows")?.textContent.includes("terminal-ok")`)
	v.click("[data-test=new-terminal]")
	v.wait("second tab", `document.querySelectorAll(".term-tab").length===2&&document.querySelectorAll(".xterm").length===2`)
	v.click(".term-tab:first-child button")
	v.capture("terminal")
	v.click("[data-test=maximize-terminal]")
	v.wait("maximized terminal", `document.querySelector(".terminal-dock.full")`)
	v.eval(`window.dispatchEvent(new KeyboardEvent("keydown",{ctrlKey:true,code:"Backquote",bubbles:true}))`)
	v.wait("hidden shell", `document.querySelector(".terminal-dock").hidden`)
	v.click("[data-test=terminal]")
	v.wait("tab retention", `!document.querySelector(".terminal-dock").hidden&&document.querySelector(".xterm-rows")?.textContent.includes("terminal-ok")`)
	v.click(".term-tab:first-child .icon")
	v.wait("only second shell", `document.querySelectorAll(".term-tab").length===1`)
	v.click("[data-test=terminal]")
}

func (v view) worktreeTask() {
	v.t.Helper()
	check(v.t, os.WriteFile(filepath.Join(fixtureFolder, ".git", "info", "exclude"), []byte("report.txt\n"), 0600))
	v.w.SetSize(660, 530)
	v.click("[data-test=new-task]")
	v.wait("isolated task form", `innerWidth<=680 && document.querySelector("[data-test=task-worktree]")?.checked===false`)
	v.fill("input[name=title]", "Edit a separate copy")
	v.fill("textarea[name=goal]", "Edit in a separate copy")
	v.click("[data-test=task-worktree]")
	v.wait("isolated task option", `document.querySelector("[data-test=task-worktree]").checked && document.querySelector(".task-form").scrollWidth<=document.querySelector(".task-form").clientWidth+1`)
	v.click("[data-test=run-task]")
	v.wait("isolated task result", `document.querySelector("[data-test=task-status]")?.dataset.state==="review" && document.querySelector(".task-detail .markdown")?.textContent.includes("Background result") && !document.querySelector("[data-test=delete-task]")`)
	v.wait("isolated task fits", `[...document.querySelectorAll("dialog,.task-view,.task-detail,.task-copy-actions")].every(n=>n.scrollWidth<=n.clientWidth+1)`)
	v.click("[data-test=review-task]")
	v.wait("ignored task output", `document.querySelector(".diff-content")?.textContent.includes("+task note") && document.querySelector(".file-list button[aria-pressed=true] .change-label")?.textContent.includes("Git")`)
	v.click(".file-list button[title^='review.txt']")
	v.wait("isolated preview", `document.querySelector(".diff-content")?.textContent.includes("+isolated") && !document.querySelector("[data-test=undo-writes], [data-test=git-history]")`)
	v.click("[data-test=back-to-task]")
	v.click("dialog .modal-head button")
	v.w.SetSize(1136, 764)
	v.wait("project copy in sidebar", `!document.querySelector("dialog") && document.querySelector(".task-copies [data-state=review]")?.textContent.includes("Edit a separate copy")`)
	v.click(".task-copies [data-state=review]")
	v.wait("direct copy review", `document.querySelector("[data-test=back-to-task]") && document.querySelector(".diff-content")?.textContent.includes("+task note")`)
	v.click("[data-test=back-to-task]")
	v.w.SetSize(660, 530)
	v.click("[data-test=remove-worktree]")
	v.wait("dirty copy retained", `document.querySelector(".task-error") && document.querySelector("[data-test=review-task]")`)
	v.click("[data-test=reveal-task]")
	select {
	case dir := <-revealedCopy:
		// Restore only this fixture file, as a user would after saving their work.
		check(v.t, os.WriteFile(filepath.Join(dir, "review.txt"), []byte("before\n"), 0600))
		check(v.t, os.Remove(filepath.Join(dir, "report.txt")))
		check(v.t, os.Remove(filepath.Join(testProfile(filepath.Dir(fixtureFolder)), "tasks", filepath.Base(dir)+".txt")))
	case <-time.After(5 * time.Second):
		v.t.Fatal("copy not revealed")
	}
	v.click("[data-test=task-item]")
	v.wait("missing answer with working copy", `document.querySelector("[data-test=task-answer-unavailable]") && document.querySelector("[data-test=review-task]") && !document.querySelector(".task-detail .markdown")`)
	v.click("[data-test=remove-worktree]")
	v.wait("clean copy removed", `document.querySelector("[data-test=task-status]")?.dataset.state==="done" && !document.querySelector("[data-test=review-task]")`)
	// Editing a saved model retires its old ID. Reopening a task must never
	// automatically select a replacement, even for the same endpoint.
	v.click("dialog .modal-head button")
	v.wait("removed copy leaves sidebar", `!document.querySelector("dialog") && !document.querySelector(".task-copies")`)
	v.click("[data-test=settings]")
	v.wait("previous connection", `document.querySelector("input[name=name]")?.value==="Read-only fixture"`)
	v.fill("input[name=name]", "Replacement fixture")
	v.click("dialog button[type=submit]")
	v.wait("updated connection", `!document.querySelector("dialog")&&document.querySelector(".model").textContent.includes("Replacement fixture")`)
	v.click("[data-test=tasks]")
	v.click("[data-test=task-item]")
	v.wait("explicit retry required", `document.querySelector("[data-test=retry-provider]")?.value===""&&document.querySelector("[data-test=retry-task]")?.disabled`)
	provider, ok := v.eval(`[...document.querySelector("[data-test=retry-provider]").options].find(o=>o.text.includes("Replacement fixture"))?.value`).(string)
	if !ok || provider == "" {
		v.t.Fatal("replacement missing from retry choices")
	}
	v.fill("[data-test=retry-provider]", provider)
	v.wait("retry enabled", `!document.querySelector("[data-test=retry-task]").disabled && document.querySelector(".task-detail").scrollWidth<=document.querySelector(".task-detail").clientWidth+1`)
	v.click("[data-test=delete-task]")
	v.click("[data-test=confirm-task]")
	v.wait("isolated task removed", `document.querySelector(".task-empty")`)
	src, err := os.ReadFile(filepath.Join(fixtureFolder, "review.txt"))
	check(v.t, err)
	if string(src) != "approved once\n" {
		v.t.Fatal("background edit reached the original project")
	}
	v.w.SetSize(1136, 764)
}

func (v view) installedTools() {
	data := bunFixture(v.t, "local-cli")
	for _, name := range []string{"codex", "pi"} {
		check(v.t, os.WriteFile(filepath.Join(filepath.Dir(fixtureFolder), "test-"+name), data, 0700))
	}
	for _, tool := range []string{"codex", "pi"} {
		v.click("[data-test=settings]")
		v.click("[data-panel=agent]")
		toggle := "[data-test=" + tool + "-tool] [role=switch]"
		v.wait("tool detected without a picker", `document.querySelector(`+quote(toggle)+`)?.matches(':enabled[aria-checked="false"]') && !document.querySelector(".custom-tools").open`)
		if tool == "codex" {
			v.w.SetSize(660, 530)
			v.wait("tools fit narrow settings", `innerWidth<=680 && [...document.querySelectorAll(".local-tool, .modal-body")].every(n=>n.scrollWidth <= n.clientWidth+1)`)
			v.capture("tools-narrow")
			v.w.SetSize(1136, 764)
			v.wait("full tools window", `innerWidth>1000`)
		}
		v.click(toggle)
		selector := "[data-test=use-" + tool + "]"
		v.wait("CLI enabled", `document.querySelector(`+quote(toggle)+`)?.ariaChecked==="true" && document.querySelector(`+quote(selector)+`)`)
		if tool == "codex" {
			v.click(toggle)
			v.wait("disabled tool still installed", `document.querySelector(`+quote(toggle)+`)?.matches(':enabled[aria-checked="false"]') && !document.querySelector(`+quote(selector)+`)`)
			v.click(toggle)
			v.wait("CLI re-enabled", `document.querySelector(`+quote(selector)+`)`)
			v.capture("tools")
		}
		v.click(selector)
		v.wait("tool ready", `!document.querySelector("dialog")&&document.querySelector(".model").textContent.includes("CLI")`)
		v.fill(".composer textarea", "fixture prompt")
		v.click("[data-test=send]")
		v.wait("external CLI", `document.querySelector(".markdown")?.textContent.includes("fixture ready")&&!document.querySelector(".create").disabled`)
	}
}
func (v view) accountFlow() {
	v.fill(".composer textarea", "Unsaved draft")
	v.click("[data-test=settings]")
	v.click("[data-panel=account]")
	v.click("[data-test=signin]")
	v.wait("device code", `document.querySelector("[data-test=user-code]")?.textContent==="ABCDEFG2"`)
	v.capture("device")
	v.click("[data-test=cancel-login]")
	v.wait("sign-in cancelled", `document.querySelector("[data-test=signin]")`)
	// Signing out must remain possible while the account panel loads search settings.
	release := make(chan struct{})
	pauseCredentialRead <- release
	defer close(release)
	v.click("[data-test=signin]")
	v.wait("signed in", `document.querySelector("[data-test=viewer]")?.textContent==="Ada"`)
	v.wait("pending credential read", `document.querySelector(".web-search-status .spin")`)
	v.wait("account isolation", `document.querySelector("[data-test=import-history]")&&!document.querySelector(".terminal-dock,.recent-project")&&!document.querySelector(".composer textarea").value&&document.querySelectorAll(".chat-row").length===1&&document.querySelector("[data-test=history]").ariaChecked==="false"`)
	v.capture("account")
	v.click("[data-test=signout]")
	v.chooseLocal()
	v.wait("local profile restored", `document.querySelector(".recent-project")&&document.querySelector("[data-test=history]").ariaChecked==="true"`)
	v.click(".recent-project")
	v.wait("reopened", `document.querySelector(".project span").textContent==="sample-project"&&document.querySelectorAll(".chat-row").length>=4`)
	v.w.SetSize(660, 520)
	time.Sleep(200 * time.Millisecond)
	v.wait("no horizontal overflow with new tools", `[...document.querySelectorAll("main,aside,header,.compose-tools,.welcome")].every(n=>n.scrollWidth<=n.clientWidth+1)`)
	v.capture("reopen")
}
