package agent_test

import (
	"context"
	"slices"
	"sync"
	"sync/atomic"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func TestReplayLineageAndExplicitRestore(t *testing.T) {
	ctx := t.Context()
	a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	db, svc, m, _, _, c := openToolTestEnv(t, a)
	var calls atomic.Int32
	a.respond = func(context.Context, provider.Request) (string, *apperr.Error) {
		calls.Add(1)
		return "offline-result", nil
	}
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	p, err := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, storage.TaskPlan{Goal: "unchanged", Steps: []storage.PlanStep{{Text: "A"}, {Text: "B"}, {Text: "C", DependsOn: []int{1, 2}}}})
	check(err)
	in := workInput(c, "plan")
	in.Work.PlanAnchor = p.Anchor
	in.Work.PlanRevision = p.Revision
	in.TokenLimit = 50000
	run, err := m.StartRun(ctx, in)
	check(err)
	m.Wait()
	snap, err := svc.GetConversation(ctx, c.ID)
	check(err)
	firstAnswer := snap.SelectedPath[1].ID
	page, err := m.ListTasks(ctx, c.ID, "", 5)
	check(err)
	source := agent.TaskResumeSource{ConversationID: c.ID, TaskID: page.Items[0].TaskID, SourceRunID: run, ExpectedRevision: snap.Conversation.SelectionRevision}

	for _, name := range []string{"B2", "B3"} {
		state, e := m.TaskState(ctx, c.ID, source.ExpectedRevision)
		check(e)
		state.Plan.Steps[1].Text = name
		_, e = m.SaveTaskPlan(ctx, c.ID, source.ExpectedRevision, state.Plan)
		check(e)
		preview, e := m.PreviewTaskReplay(ctx, source)
		check(e)
		accepted, e := m.ReplayTask(ctx, agent.ResumeTaskInput{Source: source, ClientRequestID: name, PreviewHash: preview.PreviewHash})
		check(e)
		m.Wait()
		snap, e = svc.GetConversation(ctx, c.ID)
		check(e)
		source.SourceRunID = accepted.RunID
		source.ExpectedRevision = snap.Conversation.SelectionRevision
	}
	before := calls.Load()
	spent, e := db.Tasks().Spent(ctx, source.TaskID)
	check(e)
	selectAnswer := func(id string) {
		view, e := svc.SelectBranch(ctx, chat.SelectBranchInput{ConversationID: c.ID, TargetMessageID: id, ExpectedRevision: source.ExpectedRevision, Mode: chat.BranchSelectExactEndpoint})
		check(e)
		source.ExpectedRevision = view.Conversation.SelectionRevision
	}
	selectAnswer(firstAnswer)
	if _, err := m.PreviewTaskReplay(ctx, source); err == nil {
		t.Fatal("accepted ancestor")
	}
	sibling, e := m.TaskState(ctx, c.ID, source.ExpectedRevision)
	check(e)
	sibling.Plan.Steps[1].Text = "edit on old answer"
	_, e = m.SaveTaskPlan(ctx, c.ID, source.ExpectedRevision, sibling.Plan)
	check(e)
	if _, e = m.PreviewTaskReplay(ctx, source); e == nil {
		t.Fatal("accepted a sibling carrying the same goal")
	}
	restore := agent.TaskRestoreSource{Latest: source, HistoricalRunID: run}
	if _, err := m.PreviewTaskRestore(ctx, restore); err == nil {
		t.Fatal("allowed a write on an old branch")
	}
	selectAnswer(snap.SelectedPath[1].ID)
	restore.Latest = source
	preview, err := m.PreviewTaskRestore(ctx, restore)
	check(err)
	if preview.Current.Steps[1].Text != "B3" || preview.Historical.Steps[1].Text != "B" {
		t.Fatal("wrong diff")
	}
	if _, err := m.RestoreTaskPlan(ctx, restore, ""); err == nil {
		t.Fatal("missing confirmation")
	}
	edited := preview.Current
	edited.Steps[1].Text = "more changes"
	_, err = m.SaveTaskPlan(ctx, c.ID, source.ExpectedRevision, edited)
	check(err)
	if _, err := m.RestoreTaskPlan(ctx, restore, preview.PreviewHash); err == nil {
		t.Fatal("stale head accepted")
	}
	preview, err = m.PreviewTaskRestore(ctx, restore)
	check(err)
	restored, err := m.RestoreTaskPlan(ctx, restore, preview.PreviewHash)
	check(err)
	if restored.ParentAnchor != preview.Current.Anchor || restored.ParentRevision != preview.Current.Revision || restored.Steps[1].Text != "B" {
		t.Fatal("missing parent or restored content")
	}
	if _, err := m.RestoreTaskPlan(ctx, restore, preview.PreviewHash); err == nil {
		t.Fatal("duplicate restore changed head")
	}
	replay, err := m.PreviewTaskReplay(ctx, source)
	check(err)
	if replay.NewCalls != 2 || replay.Spent != spent || calls.Load() != before {
		t.Fatal("restore incurred calls or changed spending")
	}
	latest, err := db.Tasks().Attempt(ctx, c.ID, source.TaskID, "")
	check(err)
	if latest.RunID != source.SourceRunID || latest.Number != 3 {
		t.Fatal("restore created an attempt")
	}
	// An independent review is still required to execute the restored plan.
	accepted, err := m.ReplayTask(ctx, agent.ResumeTaskInput{Source: source, ClientRequestID: "restored", PreviewHash: replay.PreviewHash})
	check(err)
	m.Wait()
	if accepted.AttemptNo != 4 || calls.Load() != before+2 {
		t.Fatal("wrong restored run")
	}
	check(svc.DeleteConversation(ctx, c.ID))
	if _, err := m.PreviewTaskRestore(ctx, restore); err == nil {
		t.Fatal("restored after deletion")
	}
}

func TestReplayMovesInsertsChecksAndConcurrentConfirmation(t *testing.T) {
	ctx := t.Context()
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	var calls atomic.Int32
	a := &parallelAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	a.respond = func(context.Context, provider.Request) (string, *apperr.Error) {
		calls.Add(1)
		return "same output", nil
	}
	_, svc, m, _, _, c := openToolTestEnv(t, a)
	in := reviewPlan(t, m, c, false)
	in.Work.Targets = in.Work.Targets[:1]
	run, err := m.StartRun(ctx, in)
	check(err)
	m.Wait()
	rows, err := m.ListTasks(ctx, c.ID, "", 1)
	check(err)
	task := rows.Items[0].TaskID
	for _, mode := range []string{"move", "insert", "check", "edit"} {
		snap, e := svc.GetConversation(ctx, c.ID)
		check(e)
		rev := snap.Conversation.SelectionRevision
		src := agent.TaskResumeSource{TaskID: task, ConversationID: c.ID, SourceRunID: run, ExpectedRevision: rev}
		state, e := m.TaskState(ctx, c.ID, rev)
		check(e)
		s := state.Plan.Steps
		var want int
		var label string
		switch mode {
		case "move":
			// The original producers move, changing the numbered inputs of C.
			state.Plan.Steps = []storage.PlanStep{s[3], s[0], s[1], s[2]}
			state.Plan.Steps[3].DependsOn = []int{2, 3}
			want, label = 1, "moved"
		case "insert":
			state.Plan.Steps = append(s, storage.PlanStep{Text: "E", DependsOn: []int{4}})
			want, label = 1, "inserted"
		case "check":
			state.Plan.Steps[1].Done = true
			want, label = 2, "completion"
		case "edit":
			state.Plan.Steps[2].Text = "revised B"
			want, label = 3, "edited"
		}
		_, e = m.SaveTaskPlan(ctx, c.ID, rev, state.Plan)
		check(e)
		p, e := m.PreviewTaskReplay(ctx, src)
		check(e)
		before := calls.Load()
		if p.NewCalls != want {
			t.Fatalf("%s: want %d calls got %d", mode, want, p.NewCalls)
		}
		req := agent.ResumeTaskInput{Source: src, PreviewHash: p.PreviewHash, ClientRequestID: mode}
		// A new confirmation and a network retry can arrive in either order.
		var group sync.WaitGroup
		var results [4]agent.TaskAccepted
		var errs [4]error
		for i := range results {
			group.Go(func() {
				input := req
				if i >= 2 {
					input.ClientRequestID += "-second"
				}
				results[i], errs[i] = m.ReplayTask(ctx, input)
			})
		}
		group.Wait()
		m.Wait()
		if (errs[0] == nil) == (errs[2] == nil) || results[0] != results[1] || results[2] != results[3] || (errs[0] == nil) != (errs[1] == nil) || (errs[2] == nil) != (errs[3] == nil) {
			t.Fatal("competing confirmations", errs)
		}
		run = results[0].RunID
		if errs[0] != nil {
			run = results[2].RunID
		}
		diff, e := m.CompareTaskAttempts(ctx, c.ID, task, 0, 0)
		check(e)
		if diff.After.RunID != run || diff.After.Usage.Calls != want || int(calls.Load()-before) != want || !slices.ContainsFunc(diff.Differences, func(d agent.TaskDifference) bool { return slices.Contains(d.Changes, label) }) {
			t.Fatal("replay or diff", mode)
		}
		if (mode == "move" || mode == "check") && !slices.Contains(diff.Differences[3].Changes, "dependencies") {
			t.Fatal("changed inputs of C missing from comparison", mode)
		}
		if mode == "check" && diff.After.Steps[1].Checkpoint.State != "skipped" {
			t.Fatal("checked step not visible")
		}
	}
}
