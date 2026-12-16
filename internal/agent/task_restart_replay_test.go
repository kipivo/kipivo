package agent_test

import (
	"context"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

// Three process boundaries: after copying a removed uncertain step, during
// its reviewed replay, and before the next resume can redispatch it.
func TestReplayRestartAfterRestore(t *testing.T) {
	const env = "KIPIVO_TEST_REPLAY_RESTART"
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	dir := os.Getenv(env)
	phase := os.Getenv("KIPIVO_REPLAY_PHASE")
	if dir == "" {
		dir = t.TempDir()
		for _, stage := range []string{"restore", "replay", "resume"} {
			cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestReplayRestartAfterRestore$")
			cmd.Env = append(os.Environ(), env+"="+dir, "KIPIVO_REPLAY_PHASE="+stage)
			if err := cmd.Run(); err == nil || cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 42 {
				t.Fatal("missed crash boundary", stage, err)
			}
		}
	}
	db, err := sqlite.Open(ctx, dir)
	check(err)
	defer db.Close()
	var calls atomic.Int32
	a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	a.respond = func(_ context.Context, r provider.Request) (string, *apperr.Error) {
		calls.Add(1)
		if strings.Contains(r.Messages[0].Content, `"step":"B"`) {
			switch phase {
			case "restore":
				return "", apperr.New(apperr.CodeProviderTimeout, "fixture.timeout")
			case "replay":
				os.Exit(42)
			}
		}
		return "fixed", nil
	}
	m, svc := agent.NewManager(db, a), chat.NewService(db)
	check(m.RecoverInterrupted(ctx))
	latest := func() agent.TaskResumeSource {
		page, e := m.ListWorkspaceTasks(ctx, storage.WorkspaceTaskQuery{})
		check(e)
		if len(page.Items) != 1 {
			t.Fatal("missing restored task")
		}
		row := page.Items[0]
		return agent.TaskResumeSource{TaskID: row.Task.TaskID, ConversationID: row.ConversationID, SourceRunID: row.Task.RunID, ExpectedRevision: row.SelectionRevision}
	}
	if phase == "restore" {
		c, e := svc.CreateConversation(ctx, chat.CreateInput{})
		check(e)
		in := reviewPlan(t, m, c, false)
		in.Work.Targets = in.Work.Targets[:1]
		in.TokenLimit = 20000
		first, e := m.StartRun(ctx, in)
		check(e)
		m.Wait()
		src := latest()
		state, e := m.TaskState(ctx, c.ID, src.ExpectedRevision)
		check(e)
		s := state.Plan.Steps
		removed := s[1].ID
		state.Plan.Steps = []storage.PlanStep{s[0], s[2], s[3]}
		state.Plan.Steps[1].DependsOn = []int{1}
		_, e = m.SaveTaskPlan(ctx, c.ID, src.ExpectedRevision, state.Plan)
		check(e)
		p, e := m.PreviewTaskReplay(ctx, src)
		check(e)
		if p.NewCalls != 1 || len(p.UnknownCalls) != 0 || p.Spent != 1134 {
			t.Fatal("deleted risk triggered dispatch")
		}
		_, e = m.ReplayTask(ctx, agent.ResumeTaskInput{Source: src, ClientRequestID: "drop-B", PreviewHash: p.PreviewHash})
		check(e)
		m.Wait()
		restore := agent.TaskRestoreSource{Latest: latest(), HistoricalRunID: first}
		preview, e := m.PreviewTaskRestore(ctx, restore)
		check(e)
		restored, e := m.RestoreTaskPlan(ctx, restore, preview.PreviewHash)
		check(e)
		if restored.Steps[1].ID == removed || calls.Load() != 4 {
			t.Fatal("identity or spending changed")
		}
		os.Exit(42)
	}
	src := latest()
	if phase == "replay" {
		p, e := m.PreviewTaskReplay(ctx, src)
		check(e)
		if p.Spent != 1157 || p.NewCalls != 2 || len(p.UnknownCalls) != 1 || p.Steps[1].UncertainCallID != p.UnknownCalls[0] {
			t.Fatal("new ID concealed old risk")
		}
		req := agent.ResumeTaskInput{Source: src, ClientRequestID: "reintroduce-B", PreviewHash: p.PreviewHash}
		if _, e = m.ReplayTask(ctx, req); e == nil || calls.Load() != 0 {
			t.Fatal("unconfirmed replay")
		}
		req.AcknowledgedCallIDs = p.UnknownCalls
		_, e = m.ReplayTask(ctx, req)
		check(e)
		m.Wait()
		t.Fatal("missing dispatch")
	}
	snap, err := svc.GetConversation(ctx, src.ConversationID)
	check(err)
	if len(snap.SelectedPath) != 1 || snap.SelectedPath[0].Role != storage.RoleUser {
		t.Fatal("older answer shadows the committed question")
	}
	req, p := reviewRequest(t, m, svc, src.ConversationID)
	if len(p.UnknownCalls) != 1 || p.Spent != 2245 || p.NewCalls != 2 || calls.Load() != 0 {
		t.Fatal("recovery lost evidence", len(p.UnknownCalls), p.Spent, p.NewCalls)
	}
	req.AcknowledgedCallIDs = p.UnknownCalls
	if phase == "resume" {
		m.SetEventSink(func(e storage.RunEvent) {
			if e.Kind == storage.EventToolRequested {
				os.Exit(42)
			}
		})
	} else {
		req.ClientRequestID = "final-recovery"
	}
	_, err = m.ResumeTask(ctx, req)
	check(err)
	m.Wait()
	if phase != "" {
		t.Fatal("missing second crash")
	}
	page, err := m.ListWorkspaceTasks(ctx, storage.WorkspaceTaskQuery{State: "finished"})
	check(err)
	if len(page.Items) != 1 || page.Items[0].Task.Uncertain != 0 || page.Items[0].Task.AttemptNo != 5 || page.Items[0].Spent != 2291 || calls.Load() != 2 {
		t.Fatal("incorrect recovery")
	}
	diff, err := m.CompareTaskAttempts(ctx, src.ConversationID, src.TaskID, 3, 5)
	check(err)
	if diff.Before.Steps[1].Checkpoint.State != "uncertain" || diff.Before.Usage.Calls != 1 || diff.After.Usage.Calls != 2 || diff.Spent != 2291 {
		t.Fatal("wrong evidence after re-open")
	}
}
