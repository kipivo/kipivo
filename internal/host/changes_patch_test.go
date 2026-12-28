package host

import (
	"testing"
)

func TestParseAndApplyPatchEdgeCases(t *testing.T) {
	t.Run("multi-hunk patch", func(t *testing.T) {
		before := []byte("line1\nline2\nline3\nline4\nline5\nline6\n")
		patch := "--- a/demo.txt\n+++ b/demo.txt\n@@ -1,2 +1,2 @@\n-line1\n+LINE1\n line2\n@@ -5,2 +5,2 @@\n line5\n-line6\n+LINE6\n"
		p, err := parsePatch(patch)
		if err != nil {
			t.Fatalf("parsePatch failed: %v", err)
		}
		after, err := applyPatch(before, p)
		if err != nil {
			t.Fatalf("applyPatch failed: %v", err)
		}
		want := "LINE1\nline2\nline3\nline4\nline5\nLINE6\n"
		if string(after) != want {
			t.Fatalf("got %q, want %q", string(after), want)
		}
	})

	t.Run("no trailing newline preserved", func(t *testing.T) {
		before := []byte("alpha\nbeta")
		patch := "--- a/demo.txt\n+++ b/demo.txt\n@@ -1,2 +1,2 @@\n alpha\n-beta\n\\ No newline at end of file\n+BETA\n\\ No newline at end of file\n"
		p, err := parsePatch(patch)
		if err != nil {
			t.Fatalf("parsePatch failed: %v", err)
		}
		after, err := applyPatch(before, p)
		if err != nil {
			t.Fatalf("applyPatch failed: %v", err)
		}
		if string(after) != "alpha\nBETA" {
			t.Fatalf("got %q, want %q", string(after), "alpha\nBETA")
		}
	})

	t.Run("rejects malformed hunk line counts and mismatched context", func(t *testing.T) {
		badCount := "--- a/demo.txt\n+++ b/demo.txt\n@@ -1,3 +1,2 @@\n-a\n+b\n"
		if _, err := parsePatch(badCount); err != errPatch {
			t.Fatalf("expected errPatch for bad line count, got %v", err)
		}
		goodPatch, err := parsePatch("--- a/demo.txt\n+++ b/demo.txt\n@@ -1,1 +1,1 @@\n-expected\n+next\n")
		if err != nil {
			t.Fatalf("unexpected parse error: %v", err)
		}
		if _, err := applyPatch([]byte("different\n"), goodPatch); err != errPatch {
			t.Fatalf("expected errPatch on mismatched context, got %v", err)
		}
	})
}
