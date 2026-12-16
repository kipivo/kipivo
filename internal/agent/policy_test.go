package agent

import (
	"encoding/json"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/storage"
)

func TestPolicyPlanExcludesLocalMetadata(t *testing.T) {
	plan := storage.TaskPlan{Goal: "goal", Anchor: "anchor-private", ParentAnchor: "parent-private", Revision: 3, Steps: []storage.PlanStep{{ID: "id-private", Text: "now", InProgress: true}}}
	data, err := json.Marshal(policyPlan(plan))
	if err != nil || strings.Contains(string(data), "private") || !strings.Contains(string(data), "inProgress") || plan.Steps[0].ID == "" {
		t.Fatal("invalid or destructive projection")
	}
}

func TestPolicyCannotPromoteUnseenOrDecidedNotes(t *testing.T) {
	a := msg("a", storage.RoleUser, "visible hidden")
	b := msg("b", storage.RoleUser, "decided")
	c := msg("c", storage.RoleAssistant, "assistant")
	d := msg("d", storage.RoleUser, "private password")
	src := taskSource{sources: map[string]bool{"a": false, "b": true, "c": false, "d": false}}
	notes := []suggestedNote{{0, "visible"}, {1, "hidden"}, {2, "decided"}, {3, "assistant"}, {4, "private"}, {5, "unknown"}, {1, "visible"}, {1, "visible"}}
	got := src.verifyNotes(notes, []*storage.Message{&a, &b, &c, &d}, []string{"visible", "decided", "assistant", "private"}, 8)
	if len(got) != 1 || got[0].MessageID != "a" || got[0].Content != "visible" {
		t.Fatal("candidate crossed its source boundary")
	}
}

func TestLayerSourcesRejectForgedSelectors(t *testing.T) {
	src := layerSources{
		guide: layerGuide{Views: []planView{{Text: "pinned"}}},
		files: []managedFile{{attachment: storage.Attachment{ID: "one", Excerpt: "safe"}}}, sizes: []int{4},
		mems: []storage.BotMemory{{ID: "second"}, {ID: "first"}},
	}
	for _, q := range []layerChoice{
		{View: -1, Notes: []int{0}}, {View: 1}, {Notes: []int{1, 1}},
		{Notes: []int{-1}}, {Notes: []int{2}}, {Notes: []int{0, 1}},
		{Files: []fileChoice{{0, 5}}}, {Files: []fileChoice{{1, 1}}}, {Files: []fileChoice{{0, 4}, {0, 4}}},
	} {
		if _, err := src.render(q); err == nil {
			t.Fatal("invalid projection was accepted")
		}
	}
	if r, err := src.render(layerChoice{Files: []fileChoice{{0, 4}}, Notes: []int{1, 0}}); err != nil || len(r.Snapshot.MemoryIDs) != 2 || r.Snapshot.MemoryIDs[0] != "first" || len(r.Snapshot.AttachmentIDs) != 1 {
		t.Fatal("valid sources were not preserved")
	}
}
