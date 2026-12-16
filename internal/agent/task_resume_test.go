package agent_test

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage"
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
	for _, tc := range []string{"stale", "plan", "changed-key", "budget", "concurrent"} {
		t.Run(tc, func(t *testing.T) {
			f := &reviewFixture{before: func(_ context.Context, s string) *apperr.Error {
				if s == "B" {
					return apperr.New(apperr.CodeProviderTimeout, "fixture.timeout")
				}
				return nil
			}}
			_, svc, m, _, _, c := openToolTestEnv(t, f.adapter(t))
			in := reviewPlan(t, m, c, false)
			if tc == "budget" {
				f.before = func(context.Context, string) *apperr.Error {
					return apperr.New(apperr.CodeProviderTimeout, "fixture.timeout")
				}
				in.TokenLimit = 1088
			}
			_, err := m.StartRun(ctx, in)
			if err != nil {
				t.Fatal(err)
			}
			m.Wait()
			if tc == "budget" {
				page, err := m.ListTasks(ctx, c.ID, "", 1)
				if err != nil || len(page.Items) != 1 {
					t.Fatal("missing capped task", err)
				}
				snap, err := svc.GetConversation(ctx, c.ID)
				if err != nil {
					t.Fatal(err)
				}
				h := page.Items[0]
				_, err = m.PreviewTaskResume(ctx, agent.TaskResumeSource{ConversationID: c.ID, TaskID: h.TaskID, SourceRunID: h.RunID, ExpectedRevision: snap.Conversation.SelectionRevision})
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
