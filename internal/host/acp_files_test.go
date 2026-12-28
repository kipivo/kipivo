package host

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"testing"

	acp "github.com/coder/acp-go-sdk"
)

func TestACPReadTextRanges(t *testing.T) {
	a := &externalAgent{cwd: t.TempDir(), id: "one", prompt: &acpPrompt{ctx: t.Context()}}
	file := filepath.Join(a.cwd, "sample.txt")
	if err := os.WriteFile(file, []byte("one\ntwo\nthree"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name        string
		line, limit *int64
		want        string
		err         error
	}{
		{"whole", nil, nil, "one\ntwo\nthree", nil},
		{"first line", nil, acp.Ptr(int64(1)), "one", nil},
		{"from second", acp.Ptr(int64(2)), nil, "two\nthree", nil},
		{"empty range", acp.Ptr(int64(2)), acp.Ptr(int64(0)), "", nil},
		{"negative limit", acp.Ptr(int64(2)), acp.Ptr(int64(-1)), "two\nthree", nil},
		{"just past end", acp.Ptr(int64(4)), nil, "", nil},
		{"past end", acp.Ptr(int64(5)), nil, "", errInvalid},
		{"zero line", acp.Ptr(int64(0)), nil, "", errInvalid},
		{"maximum limit", acp.Ptr(int64(2)), acp.Ptr(int64(math.MaxInt64)), "two\nthree", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result, err := a.ReadTextFile(t.Context(), acp.ReadTextFileRequest{
				SessionId: a.id, Path: file, Line: tc.line, Limit: tc.limit,
			})
			if err != tc.err || result.Content != tc.want {
				t.Fatalf("unexpected range result, error=%v, bytes=%d", err, len(result.Content))
			}
		})
	}
}

func TestACPWriteKeepsModeAndRequiresApproval(t *testing.T) {
	a := &externalAgent{cwd: t.TempDir(), id: "one", prompt: &acpPrompt{ctx: t.Context()}}
	file := filepath.Join(a.cwd, "sample.txt")
	if err := os.WriteFile(file, []byte("before"), 0600); err != nil {
		t.Fatal(err)
	}
	r := acp.WriteTextFileRequest{SessionId: a.id, Path: file, Content: "after"}
	if _, err := a.WriteTextFile(t.Context(), r); err != errAccess {
		t.Fatal("write without a native dialog was accepted")
	}
	a.dialogs.Confirm = func(_ context.Context, kind, _, dir, path string) bool {
		return kind == "acp-write" && dir == a.cwd && filepath.Base(path) == "sample.txt"
	}
	if _, err := a.WriteTextFile(t.Context(), r); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(file)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("the replacement lost its original permissions")
	}
	data, err := os.ReadFile(file)
	if err != nil || string(data) != r.Content {
		t.Fatal("approved replacement was not published")
	}
}
