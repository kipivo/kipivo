package host

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"kipivo/internal/ai"
)

func TestMemoryToolCRUDAndSecretRejection(t *testing.T) {
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	projDir := filepath.Join(tmp, "project")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(projDir, 0o700); err != nil {
		t.Fatal(err)
	}
	dir, err := project(projDir, profile)
	if err != nil {
		t.Fatal(err)
	}
	tool := &tools{
		job: job{
			runtime: Runtime{Profile: profile},
			folder:  dir,
			owner:   "user-1",
		},
	}

	// Secret-like notes must be rejected.
	if _, err := tool.runMemoryTool(json.RawMessage(`{"action":"save","note":"api key is sk-1234567890"}`)); err == nil {
		t.Fatal("expected secret-like memory note to be rejected")
	}

	// Save a valid note.
	savedRaw, err := tool.runMemoryTool(json.RawMessage(`{"action":"save","note":"Always run bun run check before pushing"}`))
	if err != nil {
		t.Fatalf("save memory failed: %v", err)
	}
	var saved memoryEntry
	if err := json.Unmarshal([]byte(savedRaw), &saved); err != nil || saved.ID == "" {
		t.Fatalf("unexpected saved memory: %s", savedRaw)
	}

	// Search finds it.
	found, err := tool.runMemoryTool(json.RawMessage(`{"action":"search","query":"bun run check"}`))
	if err != nil || !strings.Contains(found, saved.ID) {
		t.Fatalf("search memory failed: err=%v out=%s", err, found)
	}

	// Prompt summary includes it.
	summary := tool.job.memoryPromptSummary()
	if !strings.Contains(summary, "Always run bun run check") {
		t.Fatalf("expected memory summary to include saved note, got %q", summary)
	}

	// Delete removes it.
	del, err := tool.runMemoryTool(json.RawMessage(`{"action":"delete","id":"` + saved.ID + `"}`))
	if err != nil || !strings.Contains(del, `"deleted":true`) {
		t.Fatalf("delete memory failed: err=%v out=%s", err, del)
	}
}

func TestSkillToolDiscoverAndLoad(t *testing.T) {
	tmp := t.TempDir()
	skillDir := filepath.Join(tmp, ".agents", "skills", "demo-skill")
	if err := os.MkdirAll(skillDir, 0o700); err != nil {
		t.Fatal(err)
	}
	content := "---\nname: demo-skill\ndescription: Demo guide\n---\n# Demo\nFollow step 1."
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	tool := &tools{
		job: job{folder: identity{path: tmp}},
	}
	listed, err := tool.runSkillTool(json.RawMessage(`{"action":"list"}`))
	if err != nil || !strings.Contains(listed, "demo-skill") || !strings.Contains(listed, "Demo guide") {
		t.Fatalf("unexpected skill list: err=%v out=%s", err, listed)
	}
	loaded, err := tool.runSkillTool(json.RawMessage(`{"action":"load","name":"demo-skill"}`))
	if err != nil || !strings.Contains(loaded, "Follow step 1.") {
		t.Fatalf("unexpected skill load: err=%v out=%s", err, loaded)
	}
}

func TestStructuredCompactionSummarizesOlderTurns(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "cmp-1",
			"model": "gpt-compact",
			"choices": []any{map[string]any{
				"index":         0,
				"message":       map[string]any{"role": "assistant", "content": "## Goals\nMigrate agent\n## Completed Work\nPorted SDK"},
				"finish_reason": "stop",
			}},
		})
	}))
	defer srv.Close()

	lm, err := buildAIModel(storedModel{
		Profile: Profile{API: "openai-completions", BaseURL: srv.URL + "/v1", Model: "gpt-compact"},
		Key:     "sk-test",
	}, buildAIMessageFetch())
	if err != nil {
		t.Fatal(err)
	}

	var msgs []ai.ModelMessage
	for i := range 5 {
		msgs = append(msgs, ai.UserMessage("old question "+string(rune('a'+i))), ai.AssistantMessage("old answer "+string(rune('a'+i))))
	}
	compacted, ok := compactSessionMessages(t.Context(), lm, msgs)
	if !ok {
		t.Fatal("expected structured compaction to succeed")
	}
	if len(compacted) != 2+compactionKeepRecent {
		t.Fatalf("expected %d compacted messages, got %d", 2+compactionKeepRecent, len(compacted))
	}
	if !strings.Contains(compacted[0].Content, "<conversation_summary>") || !strings.Contains(compacted[0].Content, "Ported SDK") {
		t.Fatalf("unexpected compacted summary: %q", compacted[0].Content)
	}
	if compacted[len(compacted)-1].Content != "old answer e" {
		t.Fatalf("expected newest turns preserved verbatim, got %q", compacted[len(compacted)-1].Content)
	}
}

func TestReadOnlySubagentExecutesAndReturnsSummary(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"Subagent found 2 files.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"))
	}))
	defer srv.Close()

	lm, err := buildAIModel(storedModel{
		Profile: Profile{API: "openai-completions", BaseURL: srv.URL + "/v1", Model: "gpt-sub"},
		Key:     "sk-test",
	}, buildAIMessageFetch())
	if err != nil {
		t.Fatal(err)
	}
	tool := &tools{job: job{folder: identity{path: t.TempDir()}}}
	out, err := tool.runReadOnlySubagent(t.Context(), lm, json.RawMessage(`{"task":"inspect project"}`))
	if err != nil || out != "Subagent found 2 files." {
		t.Fatalf("unexpected subagent output: err=%v out=%q", err, out)
	}
}
