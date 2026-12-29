package host

import (
	"strings"
	"testing"

	"kipivo/internal/corews"
)

func TestJobPolicyMatrix(t *testing.T) {
	fg := job{
		source:       "custom-provider",
		commandTerms: []string{"git"},
		rights:       access{write: true, browser: "chromium"},
	}.policy()
	if !fg.ProposeTask || !fg.LookupCommand || !fg.WebSearch || !fg.Browser || !fg.MCP || !fg.Write || !fg.Fallbacks {
		t.Fatalf("unexpected foreground policy: %+v", fg)
	}

	bgDefault := job{
		background:   true,
		source:       "custom-provider",
		commandTerms: []string{"git"},
		rights:       access{write: true, browser: "chromium"},
	}.policy()
	if bgDefault.ProposeTask || bgDefault.LookupCommand || bgDefault.WebSearch || bgDefault.Browser || bgDefault.MCP || bgDefault.Fallbacks || !bgDefault.Write {
		t.Fatalf("unexpected default background policy: %+v", bgDefault)
	}

	bgSearch := job{
		background:     true,
		allowWebSearch: true,
	}.policy()
	if !bgSearch.WebSearch || bgSearch.ProposeTask || bgSearch.MCP || bgSearch.Fallbacks {
		t.Fatalf("unexpected web-search background policy: %+v", bgSearch)
	}

	bgDisabled := job{
		background:     true,
		allowWebSearch: true,
		runtime:        Runtime{webSearchDisabled: true},
	}.policy()
	if bgDisabled.WebSearch {
		t.Fatalf("runtime.webSearchDisabled must override allowWebSearch: %+v", bgDisabled)
	}
}

func TestToolsWebSearchFollowsPolicy(t *testing.T) {
	// Background task with allowWebSearch + valid token enables web_search for any provider.
	bgWithToken := &tools{
		job: job{
			background:     true,
			allowWebSearch: true,
			accountSite:    issuer("https://kipivo.com"),
			accountToken:   "desktop_testtoken123",
		},
	}
	if !bgWithToken.canSearchWeb() {
		t.Fatal("expected signed-in background task with allowWebSearch to allow web_search")
	}

	// Background task without allowWebSearch stays blocked even if accountSite/token exist.
	bgBlocked := &tools{
		job: job{
			background:   true,
			accountSite:  issuer("https://kipivo.com"),
			accountToken: "desktop_testtoken123",
		},
	}
	if bgBlocked.canSearchWeb() {
		t.Fatal("expected background task without allowWebSearch to disallow web_search")
	}

	// Background task with model DisableWebSearch stays blocked even when allowWebSearch is true.
	bgModelDisabled := &tools{
		job: job{
			background:     true,
			allowWebSearch: true,
			accountSite:    issuer("https://kipivo.com"),
			accountToken:   "desktop_testtoken123",
		},
		searchDisabled: true,
	}
	if bgModelDisabled.canSearchWeb() {
		t.Fatal("expected model DisableWebSearch to override allowWebSearch")
	}

	// Verify tool catalog matches policy.
	specs, _ := nativeTools(bgWithToken.job)
	var hasWebSearch bool
	for _, s := range specs {
		if s.Name == "web_search" {
			hasWebSearch = true
		}
	}
	if !hasWebSearch {
		t.Fatal("expected nativeTools to expose web_search when policy.WebSearch is true")
	}
}

func TestTurnRequestKeepsClockOutOfSystemPromptPrefix(t *testing.T) {
	tool := &tools{
		job: job{
			accountSite:  issuer("https://kipivo.com"),
			accountToken: "desktop_testtoken123",
		},
	}
	msgs := []corews.Message{
		corews.TextMessage("system", "Base system prompt."),
		corews.TextMessage("user", "Check weather in 2 minutes"),
	}
	req, _ := tool.turnRequest([]corews.ProviderConfig{{API: "open_ai_chat", Model: "gpt-test"}}, msgs)
	if strings.Contains(req.Messages[0].Content[0].Text, "Current local time") {
		t.Fatalf("system prompt must not include volatile per-minute clock: %q", req.Messages[0].Content[0].Text)
	}
	if !strings.Contains(req.Messages[1].Content[0].Text, "[Current local time:") {
		t.Fatalf("expected latest user message to carry local clock: %q", req.Messages[1].Content[0].Text)
	}
	if strings.Contains(msgs[1].Content[0].Text, "[Current local time:") {
		t.Fatal("turnRequest must not mutate stored session messages slice")
	}
}
