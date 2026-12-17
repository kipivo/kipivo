package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func failedPlan(t *testing.T, bridge *Chat, tasks *Tasks, c storage.Conversation) (agent.TaskResumeSource, *provider.FixtureAdapter) {
	t.Helper()
	m := tasks.runs
	saved, err := tasks.Invoke(t.Context(), TaskCommand{Save: &PlanSave{
		PlanSelection: PlanSelection{ConversationID: c.ID, Revision: c.SelectionRevision},
		Plan:          &storage.TaskPlan{Goal: "fixture", Steps: []storage.PlanStep{{Text: "step"}}},
	}})
	plan := saved.Save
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
	history, err := tasks.Query(t.Context(), TaskQuery{History: &agent.TaskHistoryQuery{ConversationID: c.ID}})
	if err != nil || history.History == nil || history.History.Detail == nil || history.History.Detail.RunID != run {
		t.Fatal("missing selected attempt", err)
	}
	page := history.History.Page
	if len(page.Items) != 1 || page.Items[0].Uncertain != 1 || page.Items[0].ReportID != "" {
		t.Fatal("missing failed task", err)
	}
	snap, err := bridge.getConversation(t.Context(), c.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	return agent.TaskResumeSource{ConversationID: c.ID, TaskID: page.Items[0].TaskID, SourceRunID: run, ExpectedRevision: snap.Conversation.SelectionRevision}, a
}

func TestTaskBridge(t *testing.T) {
	bridge, m, db := workspaceFixture(t, t.TempDir())
	defer db.Close()
	initialC, err := bridge.createConversation(chat.CreateInput{})
	c := initialC.Conversation
	if err != nil {
		t.Fatal(err)
	}
	tasks := &Tasks{runs: m, store: db}
	source, a := failedPlan(t, bridge, tasks, c)
	if _, err = tasks.Query(t.Context(), TaskQuery{History: &agent.TaskHistoryQuery{ConversationID: c.ID, Limit: 51}}); err == nil {
		t.Fatal("oversized list")
	}
	if _, err = tasks.Query(t.Context(), TaskQuery{History: &agent.TaskHistoryQuery{ConversationID: c.ID, TaskID: source.TaskID, RunID: strings.Repeat("x", 257)}}); err == nil {
		t.Fatal("oversized run")
	}
	p, err := tasks.PreviewAttempt(t.Context(), attemptResume, source)
	if err != nil || p.NewCalls != 1 || len(p.UnknownCalls) != 1 {
		t.Fatal("wrong preview", err)
	}
	req := agent.ResumeTaskInput{Source: source, ClientRequestID: "retry", PreviewHash: p.PreviewHash, AcknowledgedCallIDs: p.UnknownCalls}
	for _, mode := range []TaskAttemptMode{"", "restore", "Resume"} {
		if _, err := tasks.PreviewAttempt(t.Context(), mode, source); err == nil {
			t.Fatal("unknown preview mode accepted")
		}
		if _, err := tasks.SubmitAttempt(mode, req); err == nil {
			t.Fatal("unknown submission mode accepted")
		}
	}
	if _, err := tasks.SubmitAttempt(attemptReplay, req); err == nil || a.CallCount() != 0 {
		t.Fatal("resume preview authorized a replay")
	}
	got, err := tasks.SubmitAttempt(attemptResume, req)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	if dup, err := tasks.SubmitAttempt(attemptResume, req); err != nil || dup != got || a.CallCount() != 1 {
		t.Fatal("duplicate request", err)
	}
	if _, err := tasks.SubmitAttempt(attemptReplay, req); err == nil || a.CallCount() != 1 {
		t.Fatal("replay reused a resume receipt")
	}
	history := func(run string) *agent.TaskDetail {
		t.Helper()
		out, err := tasks.Query(t.Context(), TaskQuery{History: &agent.TaskHistoryQuery{ConversationID: c.ID, TaskID: source.TaskID, RunID: run}})
		if err != nil || out.History == nil || out.History.Detail == nil || out.History.SelectedID != source.TaskID || out.History.Detail.RunID != run {
			t.Fatal("wrong history selection", err)
		}
		return out.History.Detail
	}
	d := history(got.RunID)
	if d.Previous != source.SourceRunID || len(d.Steps) != 1 || d.ReportID == "" {
		t.Fatal("no result")
	}
	id := d.Steps[0].Checkpoint.ArtifactID
	artifact := func(conversation string, offset, limit int) (*agent.ArtifactPage, error) {
		out, err := tasks.Query(t.Context(), TaskQuery{Artifact: &ArtifactQuery{ConversationID: conversation, TaskID: source.TaskID, ArtifactID: id, Offset: offset, Limit: limit}})
		return out.Artifact, err
	}
	page, err := artifact(c.ID, 0, 5)
	if err != nil || page.Next != 3 || page.Text != "字" {
		t.Fatal("bad UTF-8 page", err)
	}
	if page, err = artifact(c.ID, page.Next, 0); err != nil || page.Next != 0 || page.Text != "🙂text" {
		t.Fatal("bad second page", err)
	}
	for _, offset := range []int{-1, 1, 4, 100} {
		if _, err = artifact(c.ID, offset, 0); err == nil {
			t.Error("invalid offset", offset)
		}
	}
	if _, err = artifact(c.ID, 0, 65537); err == nil {
		t.Fatal("oversized page")
	}
	initialOther, err := bridge.createConversation(chat.CreateInput{})
	other := initialOther.Conversation
	if err != nil {
		t.Fatal(err)
	}
	if _, err = artifact(other.ID, 0, 0); err == nil {
		t.Fatal("cross-conversation artifact")
	}
	if _, err = tasks.Query(t.Context(), TaskQuery{Inspect: &AttemptRef{ConversationID: other.ID, TaskID: source.TaskID, RunID: got.RunID}}); err == nil {
		t.Fatal("cross-conversation task")
	}
	if _, err = (&Tasks{}).SubmitAttempt(attemptResume, req); err == nil {
		t.Fatal("locked workspace")
	}
	if _, err = (&Tasks{}).SubmitAttempt(attemptReplay, req); err == nil {
		t.Fatal("locked workspace replay")
	}

	// Edit the plan with the same goal and replay through the desktop bridge.
	snapAfterResume, err := bridge.getConversation(t.Context(), c.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	selection := PlanSelection{ConversationID: c.ID, Revision: snapAfterResume.Conversation.SelectionRevision}
	status, err := tasks.Query(t.Context(), TaskQuery{State: &selection})
	state := status.State
	if err != nil || len(state.Plan.Steps) != 1 {
		t.Fatalf("expected saved plan, got %+v err=%v", state, err)
	}
	if _, err := tasks.Invoke(t.Context(), TaskCommand{Save: &PlanSave{PlanSelection: selection, Plan: &storage.TaskPlan{
		Anchor:   state.Plan.Anchor,
		Revision: state.Plan.Revision,
		Goal:     state.Plan.Goal,
		Steps:    []storage.PlanStep{{ID: state.Plan.Steps[0].ID, Text: "step revised"}},
	}}}); err != nil {
		t.Fatal(err)
	}
	replaySource := agent.TaskResumeSource{
		ConversationID:   c.ID,
		TaskID:           source.TaskID,
		SourceRunID:      got.RunID,
		ExpectedRevision: snapAfterResume.Conversation.SelectionRevision,
	}
	rp, err := tasks.PreviewAttempt(t.Context(), attemptReplay, replaySource)
	if err != nil || rp.NewCalls != 1 {
		t.Fatalf("wrong replay preview: %+v err=%v", rp, err)
	}
	replayInput := agent.ResumeTaskInput{
		Source:          replaySource,
		ClientRequestID: "replay-bridge-1",
		PreviewHash:     rp.PreviewHash,
	}
	if _, err := tasks.SubmitAttempt(attemptResume, replayInput); err == nil || a.CallCount() != 1 {
		t.Fatal("replay preview authorized a resume")
	}
	replayed, err := tasks.SubmitAttempt(attemptReplay, replayInput)
	if err != nil || replayed.AttemptNo != 3 {
		t.Fatalf("wrong replay result: %+v err=%v", replayed, err)
	}
	m.Wait()
	if history(got.RunID).Kind != "resume" || history(source.SourceRunID).Kind != "start" {
		t.Fatal("historical selection followed latest attempt")
	}
	rd := history(replayed.RunID)
	if rd.Kind != "replay" || rd.PlanGoal != "fixture" {
		t.Fatalf("expected replay detail, got %+v err=%v", rd, err)
	}
}

// Exercise the desktop bindings against the streaming HTTP adapter. A and B
// must overlap. Rate-limit one of them, resume the missing branch and C, then
// edit B. The last attempt may charge for B and C only.
func TestTaskBridgeParallelResumeAndReplayUsage(t *testing.T) {
	var calls atomic.Int32
	joined := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !strings.HasSuffix(r.URL.Path, "/chat/completions") {
			t.Error("unexpected request")
			w.WriteHeader(http.StatusNotFound)
			return
		}
		switch calls.Add(1) {
		case 1:
			select {
			case <-joined:
			case <-time.After(5 * time.Second):
				t.Error("independent steps did not run in parallel")
				w.WriteHeader(http.StatusRequestTimeout)
				return
			}
		case 2:
			close(joined)
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"result"}}]}

data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":4}}

data: [DONE]

`)
	}))
	defer server.Close()
	a := testHost(t)
	if err := a.activate(t.Context(), preferenceOwner("https://test.invalid", "only")); err != nil {
		t.Fatal(err)
	}
	h := a.host
	p, err := h.providers.SaveProvider(SaveProviderInput{DisplayName: "Loopback", Endpoint: server.URL, APIKey: "test-only"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = h.chat.Invoke(t.Context(), ChatCommand{Configure: &agent.Limits{Global: 2, Provider: 2, Model: 2}}); err != nil {
		t.Fatal(err)
	}
	created, err := h.chat.Invoke(t.Context(), ChatCommand{Create: &chat.CreateInput{}})
	if err != nil || created.Create == nil {
		t.Fatal("create", err)
	}
	c := created.Create.Conversation
	selection := PlanSelection{ConversationID: c.ID, Revision: c.SelectionRevision}
	save := func(plan storage.TaskPlan) *storage.TaskPlan {
		t.Helper()
		out, err := h.tasks.Invoke(t.Context(), TaskCommand{Save: &PlanSave{PlanSelection: selection, Plan: &plan}})
		if err != nil || out.Save == nil {
			t.Fatal("save plan", err)
		}
		return out.Save
	}
	plan := save(storage.TaskPlan{Goal: "review", Steps: []storage.PlanStep{{Text: "A"}, {Text: "B"}, {Text: "C", DependsOn: []int{1, 2}}}})
	target := agent.WorkTarget{ProviderID: p.ID, ModelID: "local"}
	run, err := h.chat.StartRun(agent.StartRunInput{
		ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, ClientRequestID: "start", Intent: agent.IntentSend,
		Content: "run", ProviderID: p.ID, ModelID: target.ModelID, TokenLimit: 60000,
		Work: &agent.WorkOptions{Mode: "plan", Targets: []agent.WorkTarget{target}, PlanAnchor: plan.Anchor, PlanRevision: plan.Revision},
	})
	if err != nil {
		t.Fatal(err)
	}
	spent := 0
	source := agent.TaskResumeSource{ConversationID: c.ID}
	inspect := func(kind, runID string, count int32, successful int) agent.TaskRunView {
		t.Helper()
		h.tasks.runs.Wait()
		workspace, err := h.tasks.Query(t.Context(), TaskQuery{Workspace: &storage.WorkspaceTaskQuery{}})
		if err != nil || workspace.Workspace == nil || len(workspace.Workspace.Items) != 1 {
			t.Fatal("workspace", err)
		}
		row := workspace.Workspace.Items[0]
		if row.Task.RunID != runID || calls.Load() != count {
			t.Fatalf("unexpected dispatch count %d at %s", calls.Load(), kind)
		}
		receipt, err := h.chat.Query(t.Context(), ChatQuery{Receipt: &RunReceiptQuery{ConversationRef: ConversationRef{ConversationID: c.ID}, ClientRequestID: kind}})
		if err != nil || receipt.Receipt == nil || *receipt.Receipt != runID {
			t.Fatal("receipt did not resolve the accepted attempt", kind, err)
		}
		selection.Revision = row.SelectionRevision
		source.TaskID, source.SourceRunID, source.ExpectedRevision = row.Task.TaskID, runID, row.SelectionRevision
		out, err := h.tasks.Query(t.Context(), TaskQuery{Inspect: &AttemptRef{ConversationID: c.ID, TaskID: row.Task.TaskID, RunID: runID}})
		if err != nil || out.Inspect == nil {
			t.Fatal("inspect", err)
		}
		view := out.Inspect.View
		usage := view.Usage
		spent += usage.Charged
		if view.Kind != kind || len(view.Steps) != 3 || out.Inspect.Trace.Through != view.LastSeq {
			t.Fatal("wrong view or event cursor", kind)
		}
		if usage.Calls != 2 || usage.ReportedInput != 20*successful || usage.ReportedOutput != 4*successful ||
			usage.Charged != 24*successful+usage.Retained || row.Spent != spent {
			t.Fatalf("incorrect %s evidence %+v, spent %d", kind, usage, row.Spent)
		}
		return view
	}
	attempt := func(mode TaskAttemptMode) string {
		t.Helper()
		preview, err := h.tasks.PreviewAttempt(t.Context(), mode, source)
		if err != nil || preview.NewCalls != 2 || preview.Spent != spent || len(preview.UnknownCalls) != 0 {
			t.Fatalf("%s preview expected two calls, got %d (%v)", mode, preview.NewCalls, err)
		}
		accepted, err := h.tasks.SubmitAttempt(mode, agent.ResumeTaskInput{Source: source, PreviewHash: preview.PreviewHash, ClientRequestID: string(mode)})
		if err != nil {
			t.Fatal(err)
		}
		return accepted.RunID
	}
	first := inspect("start", run, 2, 1)
	limited := 0
	for _, step := range first.Steps[:2] {
		if step.Checkpoint.ErrorCode == string(apperr.CodeRateLimited) {
			limited++
		}
	}
	if limited != 1 || first.Steps[2].Checkpoint.State != "blocked" {
		t.Fatal("one limited branch must block its dependent step")
	}
	resumed := inspect("resume", attempt(attemptResume), 4, 2)
	for i, step := range first.Steps[:2] {
		if id := step.Checkpoint.ArtifactID; id != "" && resumed.Steps[i].Checkpoint.ArtifactID != id {
			t.Fatal("completed branch was lost")
		}
	}
	plan.Steps[1].Text = "B revised"
	save(*plan)
	replayed := inspect("replay", attempt(attemptReplay), 6, 2)
	for i, step := range replayed.Steps {
		if step.Checkpoint.ArtifactID == "" || (step.Checkpoint.ArtifactID == resumed.Steps[i].Checkpoint.ArtifactID) != (i == 0) {
			t.Fatal("wrong reuse after edit", i+1)
		}
	}
	ledger, err := h.chat.Query(t.Context(), ChatQuery{Calls: &CallListQuery{ConversationRef: ConversationRef{ConversationID: c.ID}}})
	if err != nil || ledger.Calls == nil || len(ledger.Calls.Items) != 6 {
		t.Fatal("call ledger disagrees with task attempts", err)
	}
	input, output := 0, 0
	for _, call := range ledger.Calls.Items {
		if call.InputTokens != nil && call.OutputTokens != nil && !call.Estimated {
			input += *call.InputTokens
			output += *call.OutputTokens
		}
	}
	if input != 100 || output != 20 {
		t.Fatalf("wrong reported totals across attempts: %d in, %d out", input, output)
	}
}
