package agent_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func reviewRequest(t *testing.T, m *agent.Manager, svc chat.Service, c string) (agent.ResumeTaskInput, agent.TaskResumePreview) {
	t.Helper()
	ctx := t.Context()
	page, err := m.ListTasks(ctx, c, "", 1)
	if err != nil || len(page.Items) != 1 {
		t.Fatal("missing task", err)
	}
	h := page.Items[0]
	snap, err := svc.GetConversation(ctx, c)
	if err != nil {
		t.Fatal(err)
	}
	source := agent.TaskResumeSource{ConversationID: c, TaskID: h.TaskID, SourceRunID: h.RunID, ExpectedRevision: snap.Conversation.SelectionRevision}
	preview, err := m.PreviewTaskResume(ctx, source)
	if err != nil {
		t.Fatal("preview", err)
	}
	return agent.ResumeTaskInput{ClientRequestID: "resume", Source: source, PreviewHash: preview.PreviewHash}, preview
}

func TestResumeOnlyMissingPlanSteps(t *testing.T) {
	ctx := t.Context()
	f := &reviewFixture{before: func(_ context.Context, s string) *apperr.Error {
		if s == "B" {
			return apperr.New(apperr.CodeRateLimited, "fixture.limited")
		}
		return nil
	}}
	db, svc, m, _, _, c := openToolTestEnv(t, f.adapter(t))
	in := reviewPlan(t, m, c, false)
	in.TokenLimit = 20000
	first, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	f.before = nil
	req, p := reviewRequest(t, m, svc, c.ID)
	if p.NewCalls != 2 || p.Spent != 1088+46 || len(p.UnknownCalls) != 0 || len(p.Steps) != 4 || p.Steps[2].Checkpoint.State != "blocked" {
		t.Fatal("unexpected review", p.NewCalls, p.Spent)
	}
	old, err := m.GetTask(ctx, c.ID, req.Source.TaskID, "")
	if err != nil || old.ReportID == "" {
		t.Fatal("missing partial report", err)
	}
	if err = db.Conversations().SaveDraft(ctx, c.ID, "draft"); err != nil {
		t.Fatal(err)
	}
	bad := req
	bad.AcknowledgedCallIDs = []string{"forged"}
	if _, err = m.ResumeTask(ctx, bad); err == nil {
		t.Fatal("forged confirmation")
	}
	var wg sync.WaitGroup
	var results [2]agent.TaskAccepted
	for i := range results {
		wg.Go(func() {
			accepted, err := m.ResumeTask(ctx, req)
			if err != nil {
				t.Error(err)
			}
			results[i] = accepted
		})
	}
	wg.Wait()
	m.Wait()
	got := results[0]
	if results[1] != got || got.AttemptNo != 2 || got.RunID == first {
		t.Fatal("duplicate attempt")
	}
	if again, err := m.ResumeTask(ctx, req); err != nil || again != got {
		t.Fatal("lost ack", err)
	}
	if _, err = m.ResumeTask(ctx, bad); err == nil {
		t.Fatal("conflicting retry")
	}
	if calls := f.calls(); calls != [4]int32{1, 2, 1, 1} {
		t.Fatal(calls)
	}
	d, err := m.GetTask(ctx, c.ID, got.TaskID, got.RunID)
	if err != nil || d.Previous != first || d.Status != storage.RunStatusCompleted || d.Spent != p.Spent+46 || d.ReportID == old.ReportID {
		t.Fatal("wrong linked attempt", d.Status, d.Spent, err)
	}
	for _, i := range []int{0, 3} {
		cp := d.Steps[i].Checkpoint
		if cp.State != "reused" || cp.ArtifactID != old.Steps[i].Checkpoint.ArtifactID || cp.CallID != "" || cp.Charged != 0 || cp.ProducerRunID != first {
			t.Fatal("failed reuse", i)
		}
	}
	callRows, err := db.Conversations().Calls(ctx, c.ID, 50)
	if err != nil || len(callRows) != 5 {
		t.Fatal("wrong calls", err)
	}
	messages, err := db.Messages().ListByConversation(ctx, c.ID)
	if err != nil || len(messages) != 3 || *messages[1].ParentMessageID != messages[0].ID || *messages[2].ParentMessageID != messages[0].ID {
		t.Fatal("sibling answers", err)
	}
	draft, err := db.Conversations().Draft(ctx, c.ID)
	if err != nil || draft != "draft" {
		t.Fatal("lost draft", err)
	}
	var body strings.Builder
	for offset := 0; ; {
		page, err := m.ReadTaskArtifact(ctx, c.ID, got.TaskID, d.ReportID, offset, 9)
		if err != nil {
			t.Fatal(err)
		}
		body.WriteString(page.Text)
		if page.Next == 0 {
			break
		}
		offset = page.Next
	}
	if body.String() != messages[2].Parts[0].Content {
		t.Fatal("wrong report text")
	}
	if _, err = m.ReadTaskArtifact(ctx, c.ID, "other", d.ReportID, 0, 0); err == nil {
		t.Fatal("foreign report")
	}
}

func TestTaskResumeSelectionAndGuard(t *testing.T) {
	ctx := t.Context()
	for _, tc := range []string{"stale", "plan", "changed-key", "budget", "insufficient", "concurrent"} {
		t.Run(tc, func(t *testing.T) {
			f := &reviewFixture{before: func(_ context.Context, s string) *apperr.Error {
				if s == "B" {
					return apperr.New(apperr.CodeProviderTimeout, "fixture.timeout")
				}
				return nil
			}}
			_, svc, m, _, _, c := openToolTestEnv(t, f.adapter(t))
			in := reviewPlan(t, m, c, false)
			if tc == "budget" || tc == "insufficient" {
				f.before = func(context.Context, string) *apperr.Error {
					return apperr.New(apperr.CodeProviderTimeout, "fixture.timeout")
				}
				in.TokenLimit = 1088
				if tc == "insufficient" {
					in.TokenLimit += 127 // One token short of input plus the minimum output.
				}
			}
			_, err := m.StartRun(ctx, in)
			if err != nil {
				t.Fatal(err)
			}
			m.Wait()
			if tc == "budget" || tc == "insufficient" {
				page, err := m.ListTasks(ctx, c.ID, "", 1)
				if err != nil || len(page.Items) != 1 {
					t.Fatal("missing capped task", err)
				}
				snap, err := svc.GetConversation(ctx, c.ID)
				if err != nil {
					t.Fatal(err)
				}
				h := page.Items[0]
				src := agent.TaskResumeSource{ConversationID: c.ID, TaskID: h.TaskID, SourceRunID: h.RunID, ExpectedRevision: snap.Conversation.SelectionRevision}
				_, err = m.PreviewTaskResume(ctx, src)
				if e, ok := err.(*apperr.Error); !ok || e.Code != apperr.CodeContextOverflow || f.calls() != [4]int32{1, 0, 0, 0} {
					t.Fatal("budget resume", err, f.calls())
				}
				state, err := m.TaskState(ctx, c.ID, src.ExpectedRevision)
				if err != nil {
					t.Fatal(err)
				}
				state.Plan.Steps[0].Text = "revised"
				if _, err := m.SaveTaskPlan(ctx, c.ID, src.ExpectedRevision, state.Plan); err != nil {
					t.Fatal(err)
				}
				_, err = m.PreviewTaskReplay(ctx, src)
				if e, ok := err.(*apperr.Error); !ok || e.Code != apperr.CodeContextOverflow || f.calls() != [4]int32{1, 0, 0, 0} {
					t.Fatal("budget replay", err, f.calls())
				}
				return
			}
			req, p := reviewRequest(t, m, svc, c.ID)
			before := f.calls()
			if len(p.UnknownCalls) != 1 {
				t.Fatal("missing risk")
			}
			if _, err = m.ResumeTask(ctx, req); err == nil {
				t.Fatal("missing acknowledgement accepted")
			}
			req.AcknowledgedCallIDs = p.UnknownCalls
			switch tc {
			case "stale":
				req.Source.ExpectedRevision--
			case "changed-key":
				req.PreviewHash = strings.Repeat("0", 64)
			case "plan":
				state, err := m.TaskState(ctx, c.ID, req.Source.ExpectedRevision)
				if err != nil {
					t.Fatal(err)
				}
				state.Plan.Goal = "other"
				if _, err = m.SaveTaskPlan(ctx, c.ID, req.Source.ExpectedRevision, state.Plan); err != nil {
					t.Fatal(err)
				}
			case "concurrent":
				f.before = nil
				var wg sync.WaitGroup
				var ok [2]bool
				for i := range ok {
					wg.Go(func() {
						x := req
						x.ClientRequestID += string(rune('a' + i))
						_, err := m.ResumeTask(ctx, x)
						ok[i] = err == nil
					})
				}
				wg.Wait()
				m.Wait()
				if ok[0] == ok[1] || f.calls() != [4]int32{1, 2, 1, 1} {
					t.Fatal("racing admission", ok, f.calls())
				}
				return
			}
			if _, err = m.ResumeTask(ctx, req); err == nil || before != f.calls() {
				t.Fatal("stale preview accepted")
			}
		})
	}
}

func TestResumeAssemblyOnly(t *testing.T) {
	ctx := t.Context()
	f := new(reviewFixture)
	_, svc, m, _, _, c := openToolTestEnv(t, f.adapter(t))
	m.SetEventSink(func(e storage.RunEvent) {
		if e.Kind == storage.EventMessageAppended {
			if _, err := m.CancelRun(ctx, e.RunID); err != nil {
				t.Error(err)
			}
		}
	})
	if _, err := m.StartRun(ctx, reviewPlan(t, m, c, false)); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	m.SetEventSink(nil)
	req, p := reviewRequest(t, m, svc, c.ID)
	if !p.Stopped || p.NewCalls != 0 {
		t.Fatal("expected local assembly")
	}
	if _, err := m.ResumeTask(ctx, req); err == nil {
		t.Fatal("restart without confirmation")
	}
	req.RestartStoppedTask = true
	accepted, err := m.ResumeTask(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	detail, err := m.GetTask(ctx, c.ID, accepted.TaskID, "")
	if err != nil || detail.ReportID == "" || f.calls() != [4]int32{1, 1, 1, 1} {
		t.Fatal("assembly", err)
	}
	raw, err := json.Marshal(detail)
	if err != nil || strings.Contains(string(raw), "result-A") || strings.Contains(string(raw), "inputHash") {
		t.Fatal("metadata leak")
	}
}

func TestResumeKeepsChangedBranch(t *testing.T) {
	ctx := t.Context()
	f := &reviewFixture{before: func(_ context.Context, step string) *apperr.Error {
		if step == "B" {
			return apperr.New(apperr.CodeRateLimited, "fixture.limited")
		}
		return nil
	}}
	db, svc, m, _, _, c := openToolTestEnv(t, f.adapter(t))
	if _, err := m.StartRun(ctx, reviewPlan(t, m, c, false)); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	req, _ := reviewRequest(t, m, svc, c.ID)
	snap, err := svc.GetConversation(ctx, c.ID)
	if err != nil || len(snap.SelectedPath) != 2 {
		t.Fatal("no first report", err)
	}
	root := snap.SelectedPath[0].ID
	if err = db.Conversations().SaveDraft(ctx, c.ID, "draft"); err != nil {
		t.Fatal(err)
	}
	f.before = func(ctx context.Context, step string) *apperr.Error {
		if step == "B" {
			_, err := svc.SelectBranch(ctx, chat.SelectBranchInput{ConversationID: c.ID, ExpectedRevision: req.Source.ExpectedRevision, TargetMessageID: root, Mode: chat.BranchSelectExactEndpoint})
			if err != nil {
				t.Error(err)
			}
		}
		return nil
	}
	got, err := m.ResumeTask(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	current, err := svc.GetConversation(ctx, c.ID)
	if err != nil || len(current.SelectedPath) != 1 || current.SelectedPath[0].ID != root {
		t.Fatal("overwrote selection", err)
	}
	d, err := m.GetTask(ctx, c.ID, got.TaskID, "")
	if err != nil || d.ReportMessageID == "" || d.ReportMessageID == snap.SelectedPath[1].ID {
		t.Fatal("missing sibling", err)
	}
	if draft, err := db.Conversations().Draft(ctx, c.ID); err != nil || draft != "draft" {
		t.Fatal("draft lost", err)
	}
}

type budgetAdapter struct{ *parallelAdapter }

func (a budgetAdapter) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	s, err := a.parallelAdapter.ResolveModel(ctx, id)
	s.Capabilities.MaxOutputTokens = 1936
	return s, err
}
func (a budgetAdapter) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	out := a.parallelAdapter.Stream(ctx, req, emit)
	if out.Err == nil {
		in, output := 1000, 1000
		var body struct{ Step string }
		_ = json.Unmarshal([]byte(req.Messages[0].Content), &body)
		if body.Step == "B" {
			in = 2000
		}
		if body.Step == "C" {
			in = 3000
		}
		out.Usage = &provider.Usage{InputTokens: &in, OutputTokens: &output}
	}
	return out
}

func TestTaskBudgetAcrossAttempts(t *testing.T) {
	ctx := t.Context()
	f := &reviewFixture{before: func(_ context.Context, step string) *apperr.Error {
		if step == "B" {
			return apperr.New(apperr.CodeProviderTimeout, "fixture.timeout")
		}
		return nil
	}}
	_, svc, m, _, _, c := openToolTestEnv(t, budgetAdapter{f.adapter(t)})
	in := reviewPlan(t, m, c, false)
	in.TokenLimit = 20000
	if _, err := m.StartRun(ctx, in); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	req, p := reviewRequest(t, m, svc, c.ID)
	if p.TokenLimit-p.Spent != 14000 || len(p.UnknownCalls) != 1 || p.Steps[1].Checkpoint.Reserved != 2000 {
		t.Fatal("wrong retained budget", p.Spent)
	}
	f.before = nil
	req.AcknowledgedCallIDs = p.UnknownCalls
	for range 2 {
		if _, err := m.ResumeTask(ctx, req); err != nil {
			t.Fatal(err)
		}
		m.Wait()
	}
	d, err := m.GetTask(ctx, c.ID, req.Source.TaskID, "")
	if err != nil || d.TokenLimit-d.Spent != 7000 || f.calls() != [4]int32{1, 2, 1, 1} {
		t.Fatal("incorrect charge", d.Spent, err)
	}
}

type configuredPlanAdapter struct {
	*parallelAdapter
	endpoint string
}

func (a configuredPlanAdapter) MatchesDestination(r storage.ProviderRecord) bool {
	return a.endpoint == r.Endpoint
}

func TestTaskResumeRejectsChangedSource(t *testing.T) {
	for _, mode := range []string{"endpoint", "recreated", "bot", "artifact", "graph", "missing-id", "missing-history", "detached-artifact", "changed-failed-step", "wrong-call", "missing-risk"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			f := &reviewFixture{before: func(_ context.Context, step string) *apperr.Error {
				if step == "B" {
					return apperr.New(apperr.CodeRateLimited, "fixture.limited")
				}
				return nil
			}}
			dir := t.TempDir()
			db, err := sqlite.Open(ctx, dir)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			svc := chat.NewService(db)
			c, err := svc.CreateConversation(ctx, chat.CreateInput{})
			if err != nil {
				t.Fatal(err)
			}
			rec := storage.ProviderRecord{ID: "scripted", DisplayName: "fixture", Endpoint: "https://one.invalid", CredentialRef: "local"}
			if err = db.Providers().Upsert(ctx, rec); err != nil {
				t.Fatal(err)
			}
			m := agent.NewManager(db, configuredPlanAdapter{f.adapter(t), rec.Endpoint})
			in := reviewPlan(t, m, c, false)
			writer, err := sql.Open("sqlite", filepath.Join(dir, "kipivo.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer writer.Close()
			if mode == "missing-id" {
				if _, err = writer.Exec("UPDATE task_plans SET steps=json_remove(steps,'$[0].id')"); err != nil {
					t.Fatal(err)
				}
				if _, err = m.StartRun(ctx, in); err == nil {
					t.Fatal("accepted missing ID")
				}
				return
			}
			if _, err = m.StartRun(ctx, in); err != nil {
				t.Fatal(err)
			}
			m.Wait()
			req, p := reviewRequest(t, m, svc, c.ID)
			switch mode {
			case "bot":
				b, e := db.Bots().Get(ctx, c.BotID)
				if e != nil {
					t.Fatal(e)
				}
				_, err = db.Bots().Update(ctx, b)
			case "endpoint", "recreated":
				if mode == "endpoint" {
					rec.Endpoint = "https://two.invalid"
				} else if err = db.Providers().Delete(ctx, rec.ID); err != nil {
					t.Fatal(err)
				}
				err = db.Providers().Upsert(ctx, rec)
				m.RegisterAdapter(configuredPlanAdapter{f.adapter(t), rec.Endpoint})
			case "artifact":
				id := p.Steps[0].Checkpoint.ArtifactID
				if _, err = writer.Exec("UPDATE task_artifacts SET body='modified' WHERE id=?", id); err != nil {
					t.Fatal(err)
				}
				if page, e := m.ReadTaskArtifact(ctx, c.ID, req.Source.TaskID, id, 0, 0); e == nil || page.Text != "" {
					t.Fatal("read corrupt body")
				}
			case "graph":
				_, err = writer.Exec("UPDATE task_runs SET graph='[]'")
			case "missing-history":
				_, err = writer.Exec("DELETE FROM task_checkpoints; UPDATE task_runs SET graph=NULL")
			case "detached-artifact":
				_, err = writer.Exec("UPDATE task_checkpoints SET state='failed',artifact_id=NULL WHERE position=1")
			case "changed-failed-step":
				_, err = writer.Exec("UPDATE task_plans SET steps=json_set(steps,'$[1].text','updated')")
			case "wrong-call":
				_, err = writer.Exec("UPDATE model_calls SET metadata=json_set(metadata,'$.step',3)")
			case "missing-risk":
				_, err = writer.Exec("UPDATE task_checkpoints SET state='pending',model_call_id=NULL,input_hash=NULL,reserved_tokens=0,charged_tokens=0 WHERE position=2")
			}
			if err != nil {
				t.Fatal(err)
			}
			if _, err = m.PreviewTaskResume(ctx, req.Source); err == nil {
				t.Error("accepted new preview with inconsistent history")
			}
			if _, err = m.ResumeTask(ctx, req); err == nil || f.calls() != [4]int32{1, 1, 0, 1} {
				m.Wait()
				t.Fatal("replayed changed source", err)
			}
		})
	}
}

func TestTaskStepSizeLimit(t *testing.T) {
	for _, size := range []int{128 << 10, (128 << 10) + 1} {
		ctx := t.Context()
		a := provider.NewFixtureAdapter("scripted", provider.WithFixtureChunks(strings.Repeat("x", size)))
		db, _, m, _, _, c := openToolTestEnv(t, a)
		steps := make([]storage.PlanStep, 16)
		for i := range steps {
			steps[i].Text = "item"
		}
		p, err := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, storage.TaskPlan{Goal: "size", Steps: steps})
		if err != nil {
			t.Fatal(err)
		}
		in := workInput(c, "plan")
		in.ModelID = provider.FixtureModelID
		in.Work.Targets = []agent.WorkTarget{{ProviderID: "scripted", ModelID: in.ModelID}}
		in.Work.PlanAnchor, in.Work.PlanRevision = p.Anchor, p.Revision
		if _, err = m.StartRun(ctx, in); err != nil {
			t.Fatal(err)
		}
		m.Wait()
		rows, err := db.Tasks().List(ctx, c.ID, "", 1)
		if err != nil || len(rows) != 1 || rows[0].Total != 16 {
			t.Fatal("task headers", err)
		}
		h := rows[0]
		if size == 128<<10 {
			if h.Saved != 16 || h.ReportID == "" {
				t.Fatal("missing near-limit body", h.Saved, h.Status)
			}
		} else if h.Saved != 0 || h.ReportID != "" {
			t.Fatal("oversized body retained")
		}
	}
}

// The fixture returns a late success after the stop is accepted. The task
// must keep both confirmations and reject deletion during the second attempt.
func TestTaskCancelledBranchAndActiveDeletion(t *testing.T) {
	ctx := t.Context()
	f := new(reviewFixture)
	db, svc, m, _, _, c := openToolTestEnv(t, f.adapter(t))
	other, err := svc.CreateConversation(ctx, chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	var run, branch string
	m.SetEventSink(func(e storage.RunEvent) {
		if e.Kind != storage.EventToolRequested {
			return
		}
		var payload struct {
			Step   int
			CallID string
		}
		if json.Unmarshal(e.Payload, &payload) != nil {
			t.Error("missing branch")
		}
		if payload.Step == 2 {
			run, branch = e.RunID, payload.CallID
		}
	})
	f.before = func(_ context.Context, step string) *apperr.Error {
		if step == "B" {
			if err := m.CancelBranch(run, branch); err != nil {
				t.Error(err)
			}
		}
		return nil
	}
	if _, err = m.StartRun(ctx, reviewPlan(t, m, c, false)); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	req, p := reviewRequest(t, m, svc, c.ID)
	if p.Stopped || len(p.CancelledSteps) != 1 || len(p.UnknownCalls) != 1 || p.Steps[1].Checkpoint.ArtifactID != "" || p.NewCalls != 2 {
		t.Fatal("lost stop or uncertainty")
	}
	req.AcknowledgedCallIDs = p.UnknownCalls
	if _, err = m.ResumeTask(ctx, req); err == nil {
		t.Fatal("accepted without restart confirmation")
	}
	req.RestartCancelledStepIDs = p.CancelledSteps
	ids := chat.BulkDeleteConversationsInput{ConversationIDs: []string{c.ID}}
	m.SetEventSink(nil)
	f.before = func(_ context.Context, step string) *apperr.Error {
		if step == "B" {
			if err := svc.DeleteConversation(ctx, c.ID); err == nil {
				t.Error("deleted running work")
			}
			res, err := svc.BulkDeleteConversations(ctx, ids)
			if err != nil || len(res.SkippedActiveIDs) != 1 || len(res.DeletedIDs) != 0 {
				t.Error("bulk delete lost active run", err)
			}
		}
		return nil
	}
	if _, err = m.ResumeTask(ctx, req); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	if f.calls() != [4]int32{1, 2, 1, 1} {
		t.Fatal("wrong dispatches", f.calls())
	}
	res, err := svc.BulkDeleteConversations(ctx, ids)
	if err != nil || len(res.DeletedIDs) != 1 {
		t.Fatal("idle delete", err)
	}
	if _, err = m.GetTask(ctx, c.ID, req.Source.TaskID, ""); err == nil {
		t.Fatal("orphaned task")
	}
	if _, err = m.ReadTaskArtifact(ctx, c.ID, req.Source.TaskID, p.Steps[0].Checkpoint.ArtifactID, 0, 0); err == nil {
		t.Fatal("orphaned body")
	}
	if _, err = db.Conversations().Get(ctx, other.ID); err != nil {
		t.Fatal("deleted another conversation")
	}
}
