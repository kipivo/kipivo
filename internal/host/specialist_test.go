package host

import (
	"strings"
	"testing"
)

func TestSpecialistCapabilities(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	if err := h.runtime.verifySpecialist(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func TestSpecialistContract(t *testing.T) {
	for _, q := range []coreRead{
		{"exec", "sh"}, {"git-task", ""}, {"git-inspect-batch", "a.txt"}, {"git-summary", "--help"},
		{"git-commit", "HEAD"}, {"git-inspect", "a/../b"}, {"outline", ".env"},
		{"map", "../outside"}, {"map", "--path"}, {"capabilities", ""},
	} {
		if q.limit() != 0 {
			t.Fatal("operation escaped the allowed read set", q)
		}
	}
}

func TestGitViewRejectsInvalidHeaderOrPage(t *testing.T) {
	header := "branch\x000\x00main\x00012345678901\x000\x000\x00"
	page := "?? safe.txt\x00"
	for _, bad := range []string{page, header[:len(header)-1], header + "?? .env\x00", strings.Repeat("a", summaryLimit) + header + page, header + page + "junk"} {
		if _, err := parseGitView([]byte(bad)); err == nil {
			t.Fatal("malformed combined view")
		}
	}
	v, err := parseGitView([]byte(header + page))
	if err != nil || len(v.Files) != 1 || v.Summary.Branch != "main" {
		t.Fatal("invalid combined view", err)
	}
}
