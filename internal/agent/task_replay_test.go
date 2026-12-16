package agent_test

import (
	"context"
	"strings"
	"sync"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func TestReplayEditedStepRecomputesOnlyAffectedBranch(t *testing.T) {
	ctx := t.Context()
	a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	db, svc, m, _, _, c := openToolTestEnv(t, a)

	var mu sync.Mutex
	counts := map[string]int{}
	a.respond = func(_ context.Context, r provider.Request) (string, *apperr.Error) {
		body := r.Messages[0].Content
		mu.Lock()
		defer mu.Unlock()
		switch {
		case strings.Contains(body, `"step":"Cost estimate"`):
			counts["A"]++
			return "cost-v1", nil
		case strings.Contains(body, `"step":"Delivery risk"`):
			counts["B1"]++
			return "risk-v1", nil
		case strings.Contains(body, `"step":"Delivery risk revised"`):
			counts["B2"]++
			return "risk-v2", nil
		case strings.Contains(body, `"step":"Recommendation"`):
			counts["C"]++
			if strings.Contains(body, "risk-v2") {
				return "rec-v2", nil
			}
			return "rec-v1", nil
		case strings.Contains(body, `"step":"Formatting"`):
			counts["D"]++
			return "fmt-v1", nil
		default:
			t.Errorf("unexpected step payload: %s", body)
			return "", apperr.New(apperr.CodeProviderUnavailable, "unexpected")
		}
	}

	planV1, err := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, storage.TaskPlan{
		Goal: "Proposal review",
		Steps: []storage.PlanStep{
			{Text: "Cost estimate"},
			{Text: "Delivery risk"},
			{Text: "Recommendation", DependsOn: []int{1, 2}},
			{Text: "Formatting"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	in := workInput(c, "plan")
	in.Work.PlanAnchor = planV1.Anchor
	in.Work.PlanRevision = planV1.Revision
	in.TokenLimit = 20000
	run1, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()

	if counts["A"] != 1 || counts["B1"] != 1 || counts["C"] != 1 || counts["D"] != 1 {
		t.Fatalf("unexpected initial counts: %+v", counts)
	}

	snap1, err := svc.GetConversation(ctx, c.ID)
	if err != nil {
		t.Fatal(err)
	}
	page, err := m.ListTasks(ctx, c.ID, "", 10)
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("expected 1 task, got %v %v", page, err)
	}
	taskID := page.Items[0].TaskID

	// Edit ONLY step B, keeping stable step IDs and goal unchanged.
	planV2, err := m.SaveTaskPlan(ctx, c.ID, snap1.Conversation.SelectionRevision, storage.TaskPlan{
		Anchor:   planV1.Anchor,
		Revision: planV1.Revision,
		Goal:     "Proposal review",
		Steps: []storage.PlanStep{
			{ID: planV1.Steps[0].ID, Text: "Cost estimate"},
			{ID: planV1.Steps[1].ID, Text: "Delivery risk revised"},
			{ID: planV1.Steps[2].ID, Text: "Recommendation", DependsOn: []int{1, 2}},
			{ID: planV1.Steps[3].ID, Text: "Formatting"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if planV2.Anchor == planV1.Anchor && planV2.Revision == planV1.Revision {
		t.Fatalf("expected new plan version, got %+v", planV2)
	}

	source := agent.TaskResumeSource{
		ConversationID:   c.ID,
		TaskID:           taskID,
		SourceRunID:      run1,
		ExpectedRevision: snap1.Conversation.SelectionRevision,
	}
	preview, err := m.PreviewTaskReplay(ctx, source)
	if err != nil {
		t.Fatalf("PreviewTaskReplay failed: %v", err)
	}
	// A and D reused; B and C recomputed => NewCalls == 2.
	if preview.NewCalls != 2 || len(preview.Steps) != 4 {
		t.Fatalf("expected 2 new calls across 4 steps, got newCalls=%d steps=%d", preview.NewCalls, len(preview.Steps))
	}
	if preview.Steps[0].Checkpoint.ArtifactID == "" || preview.Steps[3].Checkpoint.ArtifactID == "" {
		t.Fatal("expected A and D to be marked reused")
	}
	if preview.Steps[1].Checkpoint.ArtifactID != "" || preview.Steps[2].Checkpoint.ArtifactID != "" {
		t.Fatal("expected B and C to require recomputation")
	}

	accepted, err := m.ReplayTask(ctx, agent.ResumeTaskInput{
		Source:          source,
		ClientRequestID: "replay-1",
		PreviewHash:     preview.PreviewHash,
	})
	if err != nil {
		t.Fatalf("ReplayTask failed: %v", err)
	}
	if accepted.AttemptNo != 2 {
		t.Fatalf("expected attempt 2, got %d", accepted.AttemptNo)
	}
	// Idempotent retry returns the same run without extra calls.
	dup, err := m.ReplayTask(ctx, agent.ResumeTaskInput{
		Source:          source,
		ClientRequestID: "replay-1",
		PreviewHash:     preview.PreviewHash,
	})
	if err != nil || dup.RunID != accepted.RunID {
		t.Fatalf("idempotent replay failed: %v %+v", err, dup)
	}
	m.Wait()

	// Total dispatches: A stayed 1, D stayed 1, B2 ran 1, C ran 2.
	if counts["A"] != 1 || counts["B1"] != 1 || counts["B2"] != 1 || counts["C"] != 2 || counts["D"] != 1 {
		t.Fatalf("unexpected post-replay dispatch counts: %+v", counts)
	}

	attempt, err := db.Tasks().Attempt(ctx, c.ID, taskID, accepted.RunID)
	snap2, err := svc.GetConversation(ctx, c.ID)
	if err != nil || len(snap2.SelectedPath) != 2 {
		t.Fatalf("missing sibling reply: %v", err)
	}
	if err != nil || attempt.Kind != "replay" || attempt.PlanAnchor != snap2.SelectedPath[0].ID || attempt.PlanRevision != 1 {
		t.Fatalf("expected persisted replay attempt anchored on %q rev 1, got %+v err=%v", snap2.SelectedPath[0].ID, attempt, err)
	}
	state2, err := m.TaskState(ctx, c.ID, snap2.Conversation.SelectionRevision)
	if err != nil || state2.Plan.Anchor != attempt.PlanAnchor || state2.Plan.Revision != attempt.PlanRevision {
		t.Fatalf("expected replayed sibling branch to inherit replayed plan, got plan=%+v attempt=%+v err=%v", state2.Plan, attempt, err)
	}
	answer := snap2.SelectedPath[1].Parts[0].Content
	if !strings.Contains(answer, "cost-v1") || !strings.Contains(answer, "risk-v2") || !strings.Contains(answer, "rec-v2") || !strings.Contains(answer, "fmt-v1") {
		t.Fatalf("unexpected replayed answer:\n%s", answer)
	}

	checkReplayComparison(t, m, db, c.ID, taskID, [4]int{0, 1, 1, 0})

	// Goal change must be rejected.
	if _, err := m.SaveTaskPlan(ctx, c.ID, snap2.Conversation.SelectionRevision, storage.TaskPlan{
		Anchor:   state2.Plan.Anchor,
		Revision: state2.Plan.Revision,
		Goal:     "Completely different goal",
		Steps: []storage.PlanStep{
			{ID: planV1.Steps[0].ID, Text: "Cost estimate"},
		},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.PreviewTaskReplay(ctx, agent.TaskResumeSource{
		ConversationID:   c.ID,
		TaskID:           taskID,
		SourceRunID:      accepted.RunID,
		ExpectedRevision: snap2.Conversation.SelectionRevision,
	}); err == nil {
		t.Fatal("expected goal change to be rejected for replay")
	}
}

func TestReplayDeletedStepReusesUnaffectedSteps(t *testing.T) {
	ctx := t.Context()
	a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	db, svc, m, _, _, c := openToolTestEnv(t, a)

	var mu sync.Mutex
	counts := map[string]int{}
	a.respond = func(_ context.Context, r provider.Request) (string, *apperr.Error) {
		body := r.Messages[0].Content
		mu.Lock()
		defer mu.Unlock()
		switch {
		case strings.Contains(body, `"step":"Cost estimate"`):
			counts["A"]++
			return "cost-v1", nil
		case strings.Contains(body, `"step":"Delivery risk"`):
			counts["B"]++
			return "risk-v1", nil
		case strings.Contains(body, `"step":"Recommendation"`):
			counts["C"]++
			return "rec-v2", nil
		case strings.Contains(body, `"step":"Formatting"`):
			counts["D"]++
			return "fmt-v1", nil
		default:
			t.Errorf("unexpected step payload: %s", body)
			return "", apperr.New(apperr.CodeProviderUnavailable, "unexpected")
		}
	}

	planV1, err := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, storage.TaskPlan{
		Goal: "Evaluate vendor proposal",
		Steps: []storage.PlanStep{
			{Text: "Cost estimate"},
			{Text: "Delivery risk"},
			{Text: "Recommendation", DependsOn: []int{1, 2}},
			{Text: "Formatting"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	in := workInput(c, "plan")
	in.Work.PlanAnchor = planV1.Anchor
	in.Work.PlanRevision = planV1.Revision
	in.TokenLimit = 20000
	run1, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	snap1, err := svc.GetConversation(ctx, c.ID)
	if err != nil {
		t.Fatal(err)
	}
	page, err := m.ListTasks(ctx, c.ID, "", 10)
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("expected 1 task, got %+v err=%v", page, err)
	}
	taskID := page.Items[0].TaskID

	// Delete step B (Delivery risk); update C to depend only on A.
	if _, err := m.SaveTaskPlan(ctx, c.ID, snap1.Conversation.SelectionRevision, storage.TaskPlan{
		Anchor:   planV1.Anchor,
		Revision: planV1.Revision,
		Goal:     planV1.Goal,
		Steps: []storage.PlanStep{
			{ID: planV1.Steps[0].ID, Text: "Cost estimate"},
			{ID: planV1.Steps[2].ID, Text: "Recommendation", DependsOn: []int{1}},
			{ID: planV1.Steps[3].ID, Text: "Formatting"},
		},
	}); err != nil {
		t.Fatal(err)
	}
	src := agent.TaskResumeSource{
		ConversationID:   c.ID,
		TaskID:           taskID,
		SourceRunID:      run1,
		ExpectedRevision: snap1.Conversation.SelectionRevision,
	}
	preview, err := m.PreviewTaskReplay(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	if preview.NewCalls != 1 || len(preview.Steps) != 3 {
		t.Fatalf("expected 1 new call across 3 steps (A, D reused; C rerun), got %+v", preview)
	}
	if preview.Steps[0].Checkpoint.ArtifactID == "" || preview.Steps[1].Checkpoint.ArtifactID != "" || preview.Steps[2].Checkpoint.ArtifactID == "" {
		t.Fatalf("expected A and D reused and C recomputed, got %+v", preview.Steps)
	}
	accepted, err := m.ReplayTask(ctx, agent.ResumeTaskInput{
		Source:          src,
		ClientRequestID: "req-replay-del-2",
		PreviewHash:     preview.PreviewHash,
	})
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	mu.Lock()
	got := [4]int{counts["A"], counts["B"], counts["C"], counts["D"]}
	mu.Unlock()
	if got != [4]int{1, 1, 2, 1} {
		t.Fatalf("expected only C recomputed after deleting B, got %v", got)
	}
	checkReplayComparison(t, m, db, c.ID, taskID, [4]int{0, 0, 1, 0})
	consistent, err := db.Tasks().HistoryConsistent(ctx, taskID, accepted.RunID)
	if err != nil || !consistent {
		t.Fatalf("expected history consistent after step deletion replay, got %v err=%v", consistent, err)
	}
	if accepted.AttemptNo != 2 {
		t.Fatalf("expected attempt 2, got %d", accepted.AttemptNo)
	}
}

func TestResumeAfterReplayRecordsResumeAttempt(t *testing.T) {
	ctx := t.Context()
	f := new(reviewFixture)
	_, svc, m, _, _, c := openToolTestEnv(t, f.adapter(t))
	plan, err := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, storage.TaskPlan{
		Goal: "Review", Steps: []storage.PlanStep{{Text: "A"}, {Text: "D"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	in := workInput(c, "plan")
	in.Work.PlanAnchor, in.Work.PlanRevision = plan.Anchor, plan.Revision
	first, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()

	snap, err := svc.GetConversation(ctx, c.ID)
	if err != nil {
		t.Fatal(err)
	}
	page, err := m.ListTasks(ctx, c.ID, "", 1)
	if err != nil || len(page.Items) != 1 {
		t.Fatal("missing original task", err)
	}
	source := agent.TaskResumeSource{
		ConversationID: c.ID, TaskID: page.Items[0].TaskID, SourceRunID: first,
		ExpectedRevision: snap.Conversation.SelectionRevision,
	}
	plan.Steps[1].Text = "B"
	if _, err := m.SaveTaskPlan(ctx, c.ID, source.ExpectedRevision, plan); err != nil {
		t.Fatal(err)
	}
	preview, err := m.PreviewTaskReplay(ctx, source)
	if err != nil || preview.NewCalls != 1 {
		t.Fatal("expected only the edited step to run", err)
	}
	f.before = func(context.Context, string) *apperr.Error {
		return apperr.New(apperr.CodeRateLimited, "fixture.limited")
	}
	replay, err := m.ReplayTask(ctx, agent.ResumeTaskInput{
		Source: source, ClientRequestID: "replay", PreviewHash: preview.PreviewHash,
	})
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	f.before = nil

	req, retry := reviewRequest(t, m, svc, c.ID)
	if req.Source.SourceRunID != replay.RunID || retry.NewCalls != 1 {
		t.Fatal("expected the failed replay step to remain pending")
	}
	resume, err := m.ResumeTask(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	diff, err := m.CompareTaskAttempts(ctx, c.ID, source.TaskID, 0, 0)
	if err != nil || diff.Before.Kind != "replay" || diff.After.Kind != "resume" || diff.After.Usage.Calls != 1 {
		t.Fatal("wrong default pair", err)
	}
	pair, err := m.CompareTaskAttempts(ctx, c.ID, source.TaskID, 1, 3)
	if err != nil || pair.Before.RunID != first || pair.After.RunID != resume.RunID {
		t.Fatal("wrong pair", err)
	}
	previous, err := m.GetTask(ctx, c.ID, source.TaskID, replay.RunID)
	if err != nil || previous.Kind != "replay" || previous.Previous != first || previous.Next != resume.RunID {
		t.Fatal("replay history changed", previous.Kind, err)
	}
	latest, err := m.GetTask(ctx, c.ID, source.TaskID, "")
	if err != nil || latest.Kind != "resume" || latest.AttemptNo != 3 || latest.Previous != replay.RunID {
		t.Fatal("expected a resume after replay", latest.Kind, err)
	}
	if latest.PlanAnchor != previous.PlanAnchor || latest.PlanRevision != previous.PlanRevision ||
		latest.ReportID == "" || f.calls() != [4]int32{1, 2, 0, 1} {
		t.Fatal("resume lost the revised plan or repeated saved work", f.calls())
	}
}
