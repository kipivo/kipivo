//go:build model_live

package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

const (
	planChild  = "KIPIVO_LIVE_PLAN_CHILD"
	planLimit  = 20000
	mergeCodes = "将步骤 1 和 2 的回执编号按顺序用斜杠连接，仅输出这个结果。"
)

// Keep a separate record of what the adapter actually returned, including the
// response that the first process loses. Never export prompts or model text.
type planUsage struct {
	Input, Output int
}

type planReceipt struct {
	planUsage
	Mask int
}

type planTrace struct {
	Conversation string
	Peak         int64
	Calls        map[string]planReceipt
	Failure      apperr.Code
}

type planProbe struct {
	*parallelMeter
	remaining atomic.Int32
	mu        sync.Mutex
	trace     planTrace
	crashFile string
}

func observePlan(p piSession, limit int32, crashFile string) *planProbe {
	a := &planProbe{parallelMeter: &parallelMeter{Adapter: p.adapter}, crashFile: crashFile,
		trace: planTrace{Conversation: p.conv.ID, Calls: make(map[string]planReceipt)}}
	a.remaining.Store(limit)
	p.mgr.RegisterAdapter(a)
	return a
}

func (a *planProbe) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	var input struct{ Step string }
	if a.remaining.Add(-1) < 0 || len(req.Tools) != 0 || len(req.Messages) != 1 ||
		json.Unmarshal([]byte(req.Messages[0].Content), &input) != nil || input.Step == "" {
		return provider.Outcome{Err: apperr.New(apperr.CodeUnsupportedCapability, "test.unexpected_call")}
	}
	out := a.parallelMeter.Stream(ctx, req, emit)
	a.mu.Lock()
	defer a.mu.Unlock()
	a.trace.Peak = a.peak.Load()
	if out.Err != nil {
		a.trace.Failure = out.Err.Code
		return out
	}
	if u := out.Usage; u != nil && !u.Estimated && u.InputTokens != nil && u.OutputTokens != nil {
		mask, _ := a.identifiers.Load(req.RequestID)
		a.trace.Calls[req.RequestID] = planReceipt{planUsage{*u.InputTokens, *u.OutputTokens}, mask.(int)}
	}
	if a.crashFile != "" && input.Step == mergeCodes {
		// The provider has completed C, but the host has not yet seen its
		// Outcome. Exit without defers, SQLite close or graceful cancellation.
		a.writeTrace()
		os.Exit(42)
	}
	return out
}

func (a *planProbe) writeTrace() {
	data, err := json.Marshal(a.trace)
	if err != nil || os.WriteFile(a.crashFile, data, 0600) != nil {
		os.Exit(43)
	}
}

func (cfg piTestConfig) interruptPlan(t *testing.T, dir string) {
	ctx := t.Context()
	if os.Mkdir(dir, 0700) != nil {
		t.Fatal("expected a fresh workspace")
	}
	p := cfg.openSessionWithModels(t, filepath.Join(dir, "workspace"), "", nil)
	a := observePlan(p, 4, filepath.Join(dir, "trace.json"))
	if p.mgr.SetLimits(agent.Limits{Global: 3, Provider: 3, Model: 3}) != nil {
		t.Fatal("set concurrency limits")
	}
	plan, err := p.mgr.SaveTaskPlan(ctx, p.conv.ID, p.conv.SelectionRevision, storage.TaskPlan{
		Goal: "处理虚构的交接记录。每步只输出所要求的编号或编号组合，不要解释。",
		Steps: []storage.PlanStep{
			{Text: "第一份回执编号为 KPV7251。仅输出第一份回执编号。"},
			{Text: "第二份回执编号为 KPV7252。仅输出第二份回执编号。"},
			{Text: mergeCodes, DependsOn: []int{1, 2}},
			{Text: "独立的归档编号为 KPV7254。仅输出归档编号。"},
		},
	})
	if err != nil {
		t.Fatal("save plan")
	}
	_, err = p.mgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID: "live-plan", ConversationID: p.conv.ID, ExpectedRevision: p.conv.SelectionRevision,
		Content: plan.Goal, ProviderID: "live", ModelID: p.model, TokenLimit: planLimit,
		Work: &agent.WorkOptions{Mode: "plan", Targets: []agent.WorkTarget{{ProviderID: "live", ModelID: p.model}},
			PlanAnchor: plan.Anchor, PlanRevision: plan.Revision},
	})
	if err != nil {
		t.Fatal("start plan")
	}
	p.mgr.Wait()
	a.writeTrace()
	t.Fatal("never reached the interruption point")
}

// bun run test:model:tasks opts into seven billable requests. The same
// synthetic merge is deliberately sent twice, across a real process restart.
func TestLivePlanTasks(t *testing.T) {
	cfg := modelConfig(t)
	if dir := os.Getenv(planChild); dir != "" {
		cfg.interruptPlan(t, dir)
		return
	}
	ctx := t.Context()
	dir := filepath.Join(t.TempDir(), "plan")
	childCtx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(childCtx, os.Args[0], "-test.run=^TestLivePlanTasks$")
	cmd.Env = append(os.Environ(), planChild+"="+dir)
	err := cmd.Run()
	data, readErr := os.ReadFile(filepath.Join(dir, "trace.json"))
	var initial planTrace
	if readErr != nil || json.Unmarshal(data, &initial) != nil {
		t.Fatalf("missing child trace, process error=%v", err)
	}
	if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 42 || initial.Peak < 2 || initial.Peak > 3 || len(initial.Calls) != 4 {
		t.Fatalf("expected interruption after parallel calls with provider usage, peak=%d reported=%d code=%s", initial.Peak, len(initial.Calls), initial.Failure)
	}

	p := cfg.openSessionWithModels(t, filepath.Join(dir, "workspace"), initial.Conversation, nil)
	m := p.mgr
	probe := observePlan(p, 3, "")
	for range 2 {
		if m.RecoverInterrupted(ctx) != nil {
			t.Fatal("recover interrupted plan")
		}
	}
	page, err := m.ListTasks(ctx, p.conv.ID, "", 2)
	if err != nil || len(page.Items) != 1 || page.Items[0].Uncertain != 1 || page.Items[0].Saved != 3 {
		t.Fatal("expected three saved roots and one uncertain merge")
	}
	header := page.Items[0]
	source := agent.TaskResumeSource{ConversationID: p.conv.ID, TaskID: header.TaskID, SourceRunID: header.RunID, ExpectedRevision: p.conv.SelectionRevision}
	first, err := m.GetTask(ctx, p.conv.ID, header.TaskID, header.RunID)
	if err != nil || first.Kind != "start" || first.Status != storage.RunStatusInterrupted || len(first.Steps) != 4 || first.ReportID != "" {
		t.Fatal("missing interrupted attempt")
	}
	lost := first.Steps[2].Checkpoint
	// Use the ordinary automatic model. The merge must retain its charge
	// while leaving room for a separately acknowledged recovery call.
	if lost.Reserved <= 0 || lost.Reserved != (planLimit-first.Spent+lost.Reserved)/2 {
		t.Fatal("automatic merge did not preserve recovery headroom")
	}
	preview, err := m.PreviewTaskResume(ctx, source)
	if err != nil || preview.NewCalls != 1 || preview.Spent != first.Spent || len(preview.UnknownCalls) != 1 || preview.UnknownCalls[0] != lost.CallID {
		t.Fatal("expected only C to require confirmation and another call")
	}
	req := agent.ResumeTaskInput{Source: source, ClientRequestID: "resume", PreviewHash: preview.PreviewHash}
	var conflict *apperr.Error
	if _, err := m.ResumeTask(ctx, req); !errors.As(err, &conflict) || conflict.Code != apperr.CodeRequestConflict || probe.requests.Load() != 0 {
		t.Fatal("resume without acknowledgement must fail before dispatch")
	}
	req.AcknowledgedCallIDs = preview.UnknownCalls
	resume, err := m.ResumeTask(ctx, req)
	if err != nil || resume.AttemptNo != 2 || resume.TaskID != source.TaskID {
		t.Fatal("resume failed")
	}
	m.Wait()
	dup, err := m.ResumeTask(ctx, req)
	if err != nil || dup != resume || probe.requests.Load() != 1 {
		t.Fatal("expected one resume dispatch across two submissions")
	}
	second, err := m.GetTask(ctx, p.conv.ID, header.TaskID, resume.RunID)
	if err != nil || second.Status != storage.RunStatusCompleted || second.Kind != "resume" || second.Previous != first.RunID || len(second.Steps) != 4 {
		t.Fatalf("resume did not complete, code=%s", second.ErrorCode)
	}

	conv, err := p.db.Conversations().Get(ctx, p.conv.ID)
	if err != nil {
		t.Fatal("reload conversation")
	}
	state, err := m.TaskState(ctx, p.conv.ID, conv.SelectionRevision)
	if err != nil || len(state.Plan.Steps) != 4 {
		t.Fatal("load reviewed plan")
	}
	state.Plan.Steps[1].Text = "更正后的第二份回执编号为 KPV7253。仅输出更正后的编号。"
	revised, err := m.SaveTaskPlan(ctx, p.conv.ID, conv.SelectionRevision, state.Plan)
	if err != nil {
		t.Fatal("revise step B")
	}
	source.SourceRunID, source.ExpectedRevision = resume.RunID, conv.SelectionRevision
	review, err := m.PreviewTaskReplay(ctx, source)
	if err != nil || review.NewCalls != 2 || review.Spent != second.Spent || len(review.UnknownCalls) != 0 || len(review.Steps) != 4 {
		t.Fatal("expected B and C to require replay")
	}
	for i, step := range review.Steps {
		if (step.Checkpoint.ArtifactID != "") != (i == 0 || i == 3) {
			t.Fatalf("wrong reuse preview at step %d", i+1)
		}
	}
	req = agent.ResumeTaskInput{Source: source, ClientRequestID: "replay", PreviewHash: review.PreviewHash}
	replay, err := m.ReplayTask(ctx, req)
	if err != nil || replay.AttemptNo != 3 || replay.TaskID != source.TaskID {
		t.Fatal("replay failed")
	}
	m.Wait()
	dup, err = m.ReplayTask(ctx, req)
	if err != nil || dup != replay || probe.remaining.Load() != 0 || probe.requests.Load() != 3 || len(probe.trace.Calls) != 3 {
		t.Fatalf("expected one resume and two replay calls with usage, requests=%d reported=%d code=%s", probe.requests.Load(), len(probe.trace.Calls), probe.trace.Failure)
	}
	third, err := m.GetTask(ctx, p.conv.ID, header.TaskID, replay.RunID)
	if err != nil || third.Status != storage.RunStatusCompleted || third.Kind != "replay" || third.Previous != resume.RunID || len(third.Steps) != 4 ||
		third.PlanAnchor != header.InputMessageID || third.ReportID == second.ReportID {
		t.Fatalf("replay did not complete on the revised plan, code=%s", third.ErrorCode)
	}
	// Replay pins a copy under the shared user input so the sibling sees the revision.
	pinned, err := p.db.Conversations().PlanVersion(ctx, p.conv.ID, third.PlanAnchor, third.PlanRevision)
	if err != nil || pinned.ParentAnchor != revised.Anchor || pinned.ParentRevision != revised.Revision || third.Steps[1].Text != revised.Steps[1].Text {
		t.Fatal("replay lost the reviewed edit")
	}
	p.checkPlanLedger(t, header.TaskID, [3]agent.TaskDetail{first, second, third}, initial.Calls, probe.trace.Calls)
	t.Logf("peak=%d start=[1,1,1,1] resume=[0,0,1,0] replay=[0,1,1,0]", initial.Peak)
}

func (p piSession) planUsageEvents(t *testing.T, d agent.TaskDetail) map[int]planUsage {
	t.Helper()
	events, err := p.db.Runs().ListEventsAfter(t.Context(), d.RunID, 0)
	if err != nil || int64(len(events)) != d.LastSeq {
		t.Fatal("missing run events")
	}
	usage := map[int]planUsage{}
	for j, event := range events {
		if event.Seq != int64(j+1) {
			t.Fatal("event sequence gap")
		}
		if event.Kind != storage.EventUsage {
			continue
		}
		var u struct {
			Step, Input, Output int
			Estimated           bool
		}
		if json.Unmarshal(event.Payload, &u) != nil || u.Estimated || u.Input <= 0 || u.Output <= 0 || u.Step < 1 || u.Step > 4 || usage[u.Step].Input != 0 {
			t.Fatal("invalid or duplicate usage event")
		}
		usage[u.Step] = planUsage{u.Input, u.Output}
	}
	return usage
}

// A zero mask means the checkpoint must be inherited. The other bits identify
// the synthetic codes present in each actual request (see parallelMeter).
func (p piSession) checkPlanLedger(t *testing.T, task string, attempts [3]agent.TaskDetail, before, after map[string]planReceipt) {
	ctx := t.Context()
	rows, err := p.db.Conversations().Calls(ctx, p.conv.ID, 10)
	if err != nil || len(rows) != 7 {
		t.Fatalf("want 7 ledger rows, got %d", len(rows))
	}
	calls := make(map[string]storage.ModelCall)
	for _, row := range rows {
		calls[row.ID] = row
	}
	const (
		codeA = 1 << iota // KPV7251
		codeB
		revisedB
		codeD
	)
	masks := [3][4]int{
		{codeA, codeB, codeA | codeB, codeD},
		{0, 0, codeA | codeB, 0},
		{0, revisedB, codeA | revisedB, 0},
	}
	var input, output, spent, lost, reserved int
	for i, d := range attempts {
		receipts := after
		if i == 0 {
			receipts = before
		}
		usage := p.planUsageEvents(t, d)
		code := "KPV7252"
		if i == 2 {
			code = "KPV7253"
		}
		want := []string{"KPV7251", code, "KPV7251/" + code, "KPV7254"}
		for j, step := range d.Steps {
			c := step.Checkpoint
			root := attempts[0].Steps[j].Checkpoint
			if c.Position != j+1 || c.StepID != root.StepID {
				t.Fatal("step identity changed")
			}
			if masks[i][j] == 0 {
				if c.State != "reused" || c.ArtifactID != root.ArtifactID || c.ProducerRunID != attempts[0].RunID || c.CallID != "" || c.Charged != 0 || c.Reserved != 0 {
					t.Fatalf("invalid reuse on attempt %d step %d", i+1, j+1)
				}
				continue
			}
			row, r := calls[c.CallID], receipts[c.CallID]
			if row.RunID != d.RunID || row.Step != j+1 || row.Kind != "plan_step" || r.Mask != masks[i][j] || r.Input <= 0 || r.Output <= 0 ||
				c.Reserved != row.Snapshot.EstimatedInput+row.Snapshot.MaxOutput || row.Snapshot.MaxOutput <= 0 || row.Snapshot.MaxOutput > planLimit/2 {
				t.Fatalf("invalid dispatch, dependencies or reservation on attempt %d step %d", i+1, j+1)
			}
			input += r.Input
			output += r.Output
			if i == 0 && j == 2 {
				if c.State != "uncertain" || row.Status != "interrupted" || c.ArtifactID != "" || c.Charged != c.Reserved || row.InputTokens != nil || row.OutputTokens != nil {
					t.Fatal("lost merge must retain its reservation without inventing usage")
				}
				lost, reserved = r.Input+r.Output, c.Reserved
				spent += reserved
				continue
			}
			if c.State != "succeeded" || row.Status != "completed" || row.Estimated || row.InputTokens == nil || row.OutputTokens == nil ||
				*row.InputTokens != r.Input || *row.OutputTokens != r.Output || usage[j+1] != r.planUsage || c.Charged != r.Input+r.Output {
				t.Fatalf("receipt, ledger, usage event or charge mismatch on attempt %d step %d", i+1, j+1)
			}
			delete(usage, j+1)
			spent += r.Input + r.Output
			artifact, err := p.mgr.ReadTaskArtifact(ctx, p.conv.ID, task, c.ArtifactID, 0, 0)
			if err != nil || c.ProducerRunID != d.RunID || artifact.ProducerRunID != d.RunID || artifact.StepID != c.StepID || strings.TrimSpace(artifact.Text) != want[j] {
				t.Fatalf("wrong artifact on attempt %d step %d", i+1, j+1)
			}
		}
		if len(usage) != 0 || d.Spent != spent || d.TokenLimit != planLimit || spent > planLimit {
			t.Fatalf("invalid usage or budget at attempt %d, spent=%d expected=%d", i+1, d.Spent, spent)
		}
		if i > 0 {
			report, err := p.mgr.ReadTaskArtifact(ctx, p.conv.ID, task, d.ReportID, 0, 0)
			if err != nil || report.ProducerRunID != d.RunID || !strings.Contains(report.Text, want[2]) || (i == 2 && strings.Contains(report.Text, "KPV7252")) {
				t.Fatalf("missing or stale merge in report %d", i+1)
			}
		}
	}
	t.Logf("reported_input=%d reported_output=%d interrupted_usage=%d committed_usage=%d interrupted_reservation=%d task_spent=%d limit=%d", input, output, lost, input+output-lost, reserved, spent, planLimit)
}
