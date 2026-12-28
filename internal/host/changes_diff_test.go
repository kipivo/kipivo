package host

import (
	"strings"
	"testing"
)

func TestUnifiedPreview(t *testing.T) {
	const header = "--- a/data.txt\n+++ b/data.txt\n"
	const missing = "\\ No newline at end of file\n"
	for _, tc := range []struct{ name, before, after, want string }{
		{"unchanged", "same", "same", ""},
		{"new file", "", "new\n", header + "@@ -0,0 +1 @@\n+new\n"},
		{"deleted file", "old\n", "", header + "@@ -1 +0,0 @@\n-old\n"},
		{"no final LF", "one\n", "one", header + "@@ -1 +1 @@\n-one\n+one\n" + missing},
		{"CRLF", "旧\r\nlast", "新\r\nlast", header + "@@ -1,2 +1,2 @@\n-旧\r\n+新\r\n last\n" + missing},
		{"touching context", "x\n1\n2\n3\n4\n5\n6\ny\n", "a\n1\n2\n3\n4\n5\n6\nb\n",
			header + "@@ -1,8 +1,8 @@\n-x\n+a\n 1\n 2\n 3\n 4\n 5\n 6\n-y\n+b\n"},
		{"shifted hunks", "1\n2\n3\n4\n5\n6\n7\n8\n", "a\n1\n2\n3\n4\n5\n6\n7\nb\n",
			header + "@@ -1,3 +1,4 @@\n+a\n 1\n 2\n 3\n@@ -5,4 +6,4 @@\n 5\n 6\n 7\n-8\n+b\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			view, err := compare("data.txt", []byte(tc.before), []byte(tc.after))
			if err != nil || view.Before != tc.before || view.After != tc.after || view.Diff != tc.want {
				t.Fatalf("unexpected preview %q, error %v", view.Diff, err)
			}
		})
	}
}

func TestPreviewAtLineLimit(t *testing.T) {
	// The repeated middle has no unique anchor. It should still be context,
	// not thousands of apparent replacements.
	middle := strings.Repeat("same\n", 3498)
	before := []byte("first\n" + middle + "last\n")
	after := []byte("one\ntwo\n" + middle)
	view, err := compare("data.txt", before, after)
	want := "--- a/data.txt\n+++ b/data.txt\n" +
		"@@ -1,4 +1,5 @@\n-first\n+one\n+two\n same\n same\n same\n" +
		"@@ -3497,4 +3498,3 @@\n same\n same\n same\n-last\n"
	if err != nil || view.Diff != want {
		t.Fatalf("expected two focused hunks at the preview limit, got %d bytes, error %v", len(view.Diff), err)
	}
	if _, err := compare("data.txt", before, append(after, '\n')); err != errFile {
		t.Fatal("accepted a preview over the line limit")
	}
}
