package main

import (
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func failedPlan(t *testing.T, bridge *Chat, m *agent.Manager, c storage.Conversation) (agent.TaskResumeSource, *provider.FixtureAdapter) {
	t.Helper()
	plan, err := bridge.SaveTaskPlan(c.ID, c.SelectionRevision, storage.TaskPlan{Goal: "fixture", Steps: []storage.PlanStep{{Text: "step"}}})
	if err != nil {
		t.Fatal(err)
	}
	target := agent.WorkTarget{ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID}
	m.RegisterAdapter(provider.NewFixtureAdapter(target.ProviderID, provider.WithFixtureFailure(apperr.New(apperr.CodeProviderTimeout, "fixture.timeout"))))
	run, err := bridge.StartRun(agent.StartRunInput{ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, ClientRequestID: "fixture-plan", Intent: agent.IntentSend, Content: "run", ProviderID: target.ProviderID, ModelID: target.ModelID, Work: &agent.WorkOptions{Mode: "plan", Targets: []agent.WorkTarget{target}, PlanAnchor: plan.Anchor, PlanRevision: plan.Revision}})
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	a := provider.NewFixtureAdapter(target.ProviderID, provider.WithFixtureChunks("字🙂text"))
	m.RegisterAdapter(a)
	page, err := bridge.ListTasks(c.ID, "", 0)
	if err != nil || len(page.Items) != 1 || page.Items[0].Uncertain != 1 || page.Items[0].ReportID != "" {
		t.Fatal("missing failed task", err)
	}
	snap, err := bridge.GetConversation(c.ID)
	if err != nil {
		t.Fatal(err)
	}
	return agent.TaskResumeSource{ConversationID: c.ID, TaskID: page.Items[0].TaskID, SourceRunID: run, ExpectedRevision: snap.Conversation.SelectionRevision}, a
}

func TestTaskBridge(t *testing.T) {
	bridge, m, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	c, err := bridge.CreateConversation(chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	source, a := failedPlan(t, bridge, m, c)
	if _, err = bridge.ListTasks(c.ID, "", 51); err == nil {
		t.Fatal("oversized list")
	}
	if _, err = bridge.GetTask(c.ID, source.TaskID, strings.Repeat("x", 257)); err == nil {
		t.Fatal("oversized run")
	}
	p, err := bridge.PreviewTaskResume(source)
	if err != nil || p.NewCalls != 1 || len(p.UnknownCalls) != 1 {
		t.Fatal("wrong preview", err)
	}
	req := agent.ResumeTaskInput{Source: source, ClientRequestID: "retry", PreviewHash: p.PreviewHash, AcknowledgedCallIDs: p.UnknownCalls}
	got, err := bridge.ResumeTask(req)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	if dup, err := bridge.ResumeTask(req); err != nil || dup != got || a.CallCount() != 1 {
		t.Fatal("duplicate request", err)
	}
	d, err := bridge.GetTask(c.ID, source.TaskID, got.RunID)
	if err != nil || d.Previous != source.SourceRunID || len(d.Steps) != 1 || d.ReportID == "" {
		t.Fatal("no result", err)
	}
	id := d.Steps[0].Checkpoint.ArtifactID
	page, err := bridge.ReadTaskArtifact(c.ID, source.TaskID, id, 0, 5)
	if err != nil || page.Next != 3 || page.Text != "字" {
		t.Fatal("bad UTF-8 page", err)
	}
	if page, err = bridge.ReadTaskArtifact(c.ID, source.TaskID, id, page.Next, 0); err != nil || page.Next != 0 || page.Text != "🙂text" {
		t.Fatal("bad second page", err)
	}
	for _, offset := range []int{-1, 1, 4, 100} {
		if _, err = bridge.ReadTaskArtifact(c.ID, source.TaskID, id, offset, 0); err == nil {
			t.Error("invalid offset", offset)
		}
	}
	if _, err = bridge.ReadTaskArtifact(c.ID, source.TaskID, id, 0, 65537); err == nil {
		t.Fatal("oversized page")
	}
	other, err := bridge.CreateConversation(chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = bridge.ReadTaskArtifact(other.ID, source.TaskID, id, 0, 0); err == nil {
		t.Fatal("cross-conversation artifact")
	}
	if _, err = bridge.GetTask(other.ID, source.TaskID, ""); err == nil {
		t.Fatal("cross-conversation task")
	}
	if _, err = (&Chat{}).ResumeTask(req); err == nil {
		t.Fatal("locked workspace")
	}
	if _, err = (&Chat{}).ReplayTask(req); err == nil {
		t.Fatal("locked workspace replay")
	}

	// Edit the plan with the same goal and replay through the desktop bridge.
	snapAfterResume, err := bridge.GetConversation(c.ID)
	if err != nil {
		t.Fatal(err)
	}
	state, err := bridge.TaskState(c.ID, snapAfterResume.Conversation.SelectionRevision)
	if err != nil || len(state.Plan.Steps) != 1 {
		t.Fatalf("expected saved plan, got %+v err=%v", state, err)
	}
	if _, err := bridge.SaveTaskPlan(c.ID, snapAfterResume.Conversation.SelectionRevision, storage.TaskPlan{
		Anchor:   state.Plan.Anchor,
		Revision: state.Plan.Revision,
		Goal:     state.Plan.Goal,
		Steps:    []storage.PlanStep{{ID: state.Plan.Steps[0].ID, Text: "step revised"}},
	}); err != nil {
		t.Fatal(err)
	}
	replaySource := agent.TaskResumeSource{
		ConversationID:   c.ID,
		TaskID:           source.TaskID,
		SourceRunID:      got.RunID,
		ExpectedRevision: snapAfterResume.Conversation.SelectionRevision,
	}
	rp, err := bridge.PreviewTaskReplay(replaySource)
	if err != nil || rp.NewCalls != 1 {
		t.Fatalf("wrong replay preview: %+v err=%v", rp, err)
	}
	replayed, err := bridge.ReplayTask(agent.ResumeTaskInput{
		Source:          replaySource,
		ClientRequestID: "replay-bridge-1",
		PreviewHash:     rp.PreviewHash,
	})
	if err != nil || replayed.AttemptNo != 3 {
		t.Fatalf("wrong replay result: %+v err=%v", replayed, err)
	}
	m.Wait()
	rd, err := bridge.GetTask(c.ID, source.TaskID, replayed.RunID)
	if err != nil || rd.Kind != "replay" || rd.PlanGoal != "fixture" {
		t.Fatalf("expected replay detail, got %+v err=%v", rd, err)
	}
}
