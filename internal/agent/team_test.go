package agent

import (
	"strings"
	"testing"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/storage"
)

func TestTeamBudgetSharedAndBounded(t *testing.T) {
	root := newTeamPath(storage.Run{BotID: "lead"}, nil)
	child := newTeamPath(storage.Run{BotID: "worker"}, &delegatedJob{parent: root})
	if !root.budget.accept("worker", "first task", false) || !root.budget.accept("worker", "first task", true) || child.budget.accept("worker", " first\ntask ", false) {
		t.Fatal("duplicate accepted or preview charged")
	}
	for _, task := range []string{"first task", "second", "third"} {
		if !child.budget.accept("other", task, true) {
			t.Fatal("early limit")
		}
	}
	if root.budget.accept("worker", "fourth", true) {
		t.Fatal("tree budget exceeded")
	}
	text := strings.Repeat("字", maxDelegatedResult)
	result := delegationResult(text)
	if len(result) > maxDelegatedResult || !utf8.ValidString(result) || !strings.HasSuffix(result, "[truncated]") {
		t.Fatal("unsafe result truncation")
	}
}
