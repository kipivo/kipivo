//go:build e2e

package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

// Exercise WebView → Rust provider → host for web and local command lookups.
// Both upstreams are loopback fixtures, including the follow-up model request.
func TestWebSearchWorkflow(t *testing.T) {
	check(t, os.MkdirAll(fixtureFolder, 0700))
	pe := "pe"
	if runtime.GOOS == "windows" {
		pe += ".exe"
	}
	// Give the narrow window enough scrollback to exercise manual scrolling.
	const greeting = "你好！我可以帮你做这些事。\n\n- 查看项目文件\n- 搜索项目代码\n- 检查 Git 状态\n- 搜索网页信息"
	var rounds atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Messages []struct{ Role, Content string }
			Tools    []struct{ Function struct{ Name string } }
		}
		if r.URL.Path != "/v1/chat/completions" || json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&input) != nil || len(input.Messages) == 0 {
			t.Error("unexpected model request")
			http.Error(w, "bad request", 400)
			return
		}
		last := input.Messages[len(input.Messages)-1]
		switch rounds.Add(1) {
		case 1:
			if last.Content != "你好" {
				t.Error("missing greeting")
			}
			documentAnswer(w, greeting)
		case 2:
			web, project := false, false
			for _, tool := range input.Tools {
				web = web || tool.Function.Name == "web_search"
				project = project || tool.Function.Name == "search"
			}
			if !web || !project || len(input.Messages) != 4 || input.Messages[2].Content != greeting || last.Content != "查询北京的天气" {
				t.Error("missing conversation or distinct web and project search tools")
			}
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"search","function":{"name":"web_search","arguments":"{\"query\":\"北京今日天气\",\"count\":1}"}}]},"finish_reason":"tool_calls"}]}`+"\n\ndata: [DONE]\n\n")
		case 3:
			if last.Role != "tool" || !strings.Contains(last.Content, "测试天气晴") || !strings.Contains(last.Content, "weather.example.test/beijing") {
				t.Error("model did not receive the search result")
			}
			documentAnswer(w, "测试天气晴，来源为[测试气象站](https://weather.example.test/beijing)。[相对路径](./project) 和 [无效来源](https://user@example.test/) 不应成为网页引用。")
		case 4:
			lookup := false
			for _, tool := range input.Tools {
				lookup = lookup || tool.Function.Name == "lookup_command"
			}
			if !lookup || last.Content != "which pe" || !strings.Contains(input.Messages[0].Content, "lookup_command") {
				t.Error("missing local lookup on a follow-up question")
			}
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"lookup","function":{"name":"lookup_command","arguments":"{\"name\":\"pe\"}"}}]},"finish_reason":"tool_calls"}]}`+"\n\ndata: [DONE]\n\n")
		case 5:
			if last.Role != "tool" || last.Content != `{"name":"pe","found":true,"location":"~/.local/bin/`+pe+`"}` {
				t.Error("expected only the redacted local command result")
			}
			documentAnswer(w, "已找到 pe。")
		default:
			t.Error("unexpected repeated model request")
			http.Error(w, "unexpected replay", 400)
		}
	}))
	defer model.Close()

	v := view{t, testWindow}
	v.identitySetup()
	v.click("[data-test=signin]")
	v.wait("setup device code", `document.querySelector("[data-test=user-code]")?.textContent==="ABCDEFG2" &&
		document.querySelector("[data-test=cancel-login]") && document.querySelector("[data-test=visit-login]") &&
		!document.querySelector("[data-test=choose-local],[data-test=prompt]")`)
	v.key("Escape", false)
	v.identitySetup()
	v.click("[data-test=signin]")
	v.wait("signed in directly from setup", `document.querySelector(".welcome") && !document.querySelector("[data-test=identity-setup],dialog")`)
	v.click("[data-test=settings]")
	v.click("[data-panel=account]")
	v.wait("fixture account", `document.querySelector("[data-test=viewer]")?.textContent==="Ada"`)
	v.wait("account search credential", `document.querySelector(".web-search-status")?.textContent.includes("••••test")`)
	v.click("[data-panel=appearance]")
	v.wait("language picker", `document.querySelector(".line select")`)
	v.fill(".line select", "zh-CN")
	v.wait("Chinese labels", `document.documentElement.lang==="zh-CN"`)
	v.click("dialog .modal-head button")
	v.click("[data-test=project]")
	v.wait("project ready", `document.querySelector(".file-explorer")`)
	v.click("[data-test=model]")
	v.wait("new connection", `document.querySelector("input[name=model]")`)
	v.fill("input[name=name]", "Weather fixture")
	v.fill("input[name=model]", "sample")
	v.fill("input[name=baseUrl]", model.URL+"/v1")
	v.click("dialog button[type=submit]")
	v.wait("local model selected", `!document.querySelector("dialog") && document.querySelector(".model")?.textContent.includes("Weather fixture")`)
	for _, question := range []string{"你好", "查询北京的天气"} {
		v.fill("[data-test=prompt]", question)
		v.click("[data-test=send]")
		v.wait("completed question", `!document.querySelector(".stop") && document.querySelector(".pair:last-of-type .question")?.textContent.includes(`+quote(question)+`) && document.querySelector(".pair:last-of-type .markdown")`)
	}
	v.wait("web search activity", `document.querySelector(".activity-summary-tags")?.textContent==="搜索网页" && document.querySelector(".step .succeeded")`)
	v.wait("copyable web source without external navigation", `document.querySelectorAll(".markdown .web-source").length===1 && document.querySelector(".web-source bdi")?.textContent==="weather.example.test" && document.querySelector(".web-source button")?.getAttribute("aria-label")?.includes("复制链接") && !document.querySelector(".markdown a,.markdown img")`)
	// Exercise the button without changing the user's OS clipboard.
	v.eval(`(() => {
		Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value) => {
			document.body.dataset.copiedExpectedSource = String(value === "https://weather.example.test/beijing")
		}}})
		return true
	})()`)
	v.click(".web-source button")
	v.wait("full citation URL copied", `document.body.dataset.copiedExpectedSource === "true"`)
	v.w.SetSize(660, 520)
	v.wait("source fits a narrow chat", `window.innerWidth <= 660 && [...document.querySelectorAll(".messages,.markdown,.web-source")].every(n=>n.scrollWidth<=n.clientWidth+1)`)
	v.wait("latest citation stays visible after resize", `(() => {
		const list = document.querySelector(".messages")
		const source = document.querySelector(".web-source").getBoundingClientRect()
		const viewport = list.getBoundingClientRect()
		return source.top >= viewport.top && source.bottom <= viewport.bottom && list.scrollHeight - list.clientHeight - list.scrollTop < 2
	})()`)
	v.capture("weather-lookup")
	v.eval(`document.querySelector(".messages").scrollTop = 0`)
	v.wait("reading an earlier answer", `document.querySelector(".jump-bottom")`)
	v.w.SetSize(690, 510)
	v.wait("resized while reading", `window.innerWidth > 660 && window.innerWidth <= 690`)
	v.wait("preserved reading position", `document.querySelector(".messages").scrollTop < 2 && document.querySelector(".jump-bottom")`)
	v.click(".jump-bottom")
	v.wait("return to latest answer", `(() => {
		const list = document.querySelector(".messages")
		return list.scrollHeight - list.clientHeight - list.scrollTop < 2
	})()`)
	// Simulate a GUI launch without the user's shell PATH. TestMain owns this
	// temporary home and no installed command or shell is needed.
	home := filepath.Dir(fixtureFolder)
	t.Setenv("USERPROFILE", home)
	t.Setenv("PATH", "")
	bin := filepath.Join(home, ".local", "bin")
	check(t, os.MkdirAll(bin, 0700))
	check(t, os.WriteFile(filepath.Join(bin, pe), []byte("fixture"), 0700))
	v.fill("[data-test=prompt]", "which pe")
	v.click("[data-test=send]")
	v.wait("distinct local command activity", `!document.querySelector(".stop") &&
		document.querySelector(".pair:last-of-type .activity-summary-tags")?.textContent==="查询本机命令" &&
		document.querySelector(".pair:last-of-type .step .succeeded") &&
		document.querySelector(".pair:last-of-type .markdown")?.textContent.includes("已找到 pe")`)
	if rounds.Load() != 5 {
		t.Fatal("unexpected number of model calls")
	}
}
