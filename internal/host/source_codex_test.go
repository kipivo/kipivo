package host

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const (
	codexStart = `{"type":"thread.started","thread_id":"aB-12"}`
	codexReply = `{"type":"item.completed","item":{"type":"agent_message","text":" first "}}`
	codexDone  = `{"type":"turn.completed"}`
)

func TestCodexRequiresCleanExitBeforeResume(t *testing.T) {
	root, err := project(t.TempDir(), filepath.Join(t.TempDir(), "profile"))
	if err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(t.TempDir(), "codex")
	script := strings.Join([]string{"#!/bin/sh", "cat >/dev/null", "cat <<'EOF'", codexStart, codexReply, codexDone, "EOF", "exit 1"}, "\n")
	if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	c := codexSession{job: job{folder: root, program: external(bin)}}
	seen := false
	err = c.Ask(t.Context(), sessionPrompt{Text: "fixture"}, func(Event) error { seen = true; return nil })
	if !seen || err != errCLI || c.Alive() {
		t.Fatal("a complete reply followed by a failed exit must not yield a reusable session")
	}
}
