package agent_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

// Count only foreground reads after the run manager has drained. A composed
// response must read its header and dependent data in a single transaction.
type snapshotStore struct {
	storage.Store
	reads int
}

func (s *snapshotStore) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	s.reads++
	return s.Store.WithinTx(ctx, fn)
}

func TestWorkspaceTaskCursorFiltersAndRetention(t *testing.T) {
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	dir := t.TempDir()
	db, err := sqlite.Open(ctx, dir)
	check(err)
	defer db.Close()
	f := new(reviewFixture)
	svc, m := chat.NewService(db), agent.NewManager(db, f.adapter(t))
	list := func(q storage.WorkspaceTaskQuery) agent.WorkspaceTaskPage {
		t.Helper()
		page, e := m.ListWorkspaceTasks(ctx, q)
		check(e)
		return page
	}
	if page := list(storage.WorkspaceTaskQuery{}); page.Items == nil || len(page.Items) != 0 || page.Next != "" {
		t.Fatal("not empty")
	}
	check(db.Bots().Create(ctx, storage.Bot{ID: "bot2", Name: "Second", Revision: 1}))
	ids := []string{}
	for i, bot := range []string{"", "bot2", ""} {
		c, e := svc.CreateConversation(ctx, chat.CreateInput{BotID: bot, Title: fmt.Sprintf("case %d", i)})
		check(e)
		ids = append(ids, c.ID)
		in := reviewPlan(t, m, c, false)
		in.ClientRequestID = fmt.Sprintf("request-%d", i)
		_, e = m.StartRun(ctx, in)
		check(e)
		m.Wait()
	}
	writer, e := sql.Open("sqlite", filepath.Join(dir, "kipivo.db"))
	check(e)
	defer writer.Close()
	const stamp = "2026-02-01T01:00:00Z"
	_, e = writer.ExecContext(ctx, "UPDATE tasks SET created_at=?", stamp)
	check(e)
	page := list(storage.WorkspaceTaskQuery{State: "finished"})
	if len(page.Items) != 3 || page.Items[0].Task.Saved != 4 || page.Items[0].Task.Total != 4 || page.Items[0].Spent != 92 || page.Items[0].Task.ReportID == "" {
		t.Fatal("expected three full reports")
	}
	one := list(storage.WorkspaceTaskQuery{BotID: "bot2", ConversationID: ids[1], From: "2026-02-01T09:00:00+08:00", Until: "2026-02-01T01:00:00.001Z"})
	if len(one.Items) != 1 || one.Items[0].BotName != "Second" || one.Items[0].Title != "case 1" {
		t.Fatal("scope")
	}
	for _, q := range []storage.WorkspaceTaskQuery{{BotID: "bot2", ConversationID: ids[0]}, {Until: stamp}, {State: "active"}, {State: "review"}} {
		if len(list(q).Items) != 0 {
			t.Fatal("filter escaped")
		}
	}
	for _, q := range []storage.WorkspaceTaskQuery{{Limit: 51}, {Limit: -1}, {State: "oops"}, {From: "bad"}, {From: stamp, Until: stamp}, {Before: "wrong"}} {
		if _, err = m.ListWorkspaceTasks(ctx, q); err == nil {
			t.Fatal("invalid query accepted")
		}
	}
	snapshots := &snapshotStore{Store: db}
	reader := agent.NewManager(snapshots)
	for _, row := range page.Items {
		detail, err := m.GetTask(ctx, row.ConversationID, row.Task.TaskID, row.Task.RunID)
		check(err)
		snapshots.reads = 0
		history, err := reader.History(ctx, agent.TaskHistoryQuery{ConversationID: row.ConversationID})
		check(err)
		if snapshots.reads != 1 || len(history.Page.Items) != 1 || history.SelectedID != row.Task.TaskID || !reflect.DeepEqual(history.Detail, &detail) {
			t.Fatal("inconsistent history snapshot")
		}
		if row.ReportMessageID == "" || row.ReportMessageID != detail.ReportMessageID {
			t.Fatal("workspace source link does not point to its report")
		}
	}
	first, other := page.Items[0], page.Items[1]
	for _, q := range []agent.TaskHistoryQuery{
		{ConversationID: first.ConversationID, RunID: first.Task.RunID},
		{ConversationID: first.ConversationID, TaskID: first.Task.TaskID, RunID: other.Task.RunID},
		{ConversationID: first.ConversationID, TaskID: other.Task.TaskID, RunID: other.Task.RunID},
		{ConversationID: first.ConversationID, TaskID: first.Task.TaskID, RunID: first.Task.RunID, Before: first.Task.TaskID},
	} {
		if got, err := reader.History(ctx, q); err == nil || got.Detail != nil || got.SelectedID != "" {
			t.Fatal("history substituted an unrequested attempt")
		}
	}
	var before string
	for i, v := range page.Items {
		current := list(storage.WorkspaceTaskQuery{Limit: 1, Before: before})
		if len(current.Items) != 1 || current.Items[0] != v || (current.Next == "") != (i == 2) {
			t.Fatal("unstable cursor", i)
		}
		before = current.Next
		if i == 0 {
			check(svc.DeleteConversation(ctx, v.ConversationID))
			if _, err = m.InspectTask(ctx, v.ConversationID, v.Task.TaskID, v.Task.RunID); err == nil {
				t.Fatal("deleted trace")
			}
			if _, err = m.ReadTaskArtifact(ctx, v.ConversationID, v.Task.TaskID, v.Task.ReportID, 0, 10); err == nil {
				t.Fatal("deleted report")
			}
		}
	}
	remaining := []string{page.Items[1].ConversationID, page.Items[2].ConversationID}
	result, e := svc.BulkDeleteConversations(ctx, chat.BulkDeleteConversationsInput{ConversationIDs: remaining})
	check(e)
	if len(result.DeletedIDs) != 2 || len(list(storage.WorkspaceTaskQuery{}).Items) != 0 || f.calls() != [4]int32{3, 3, 3, 3} {
		t.Fatal("retention or extra calls")
	}
}

func TestTaskInspectionAfterRestartAndTraceGap(t *testing.T) {
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	dir := t.TempDir()
	f := &reviewFixture{before: func(_ context.Context, s string) *apperr.Error {
		if s == "B" {
			return apperr.New(apperr.CodeProviderTimeout, "fixture.secret")
		}
		return nil
	}}
	db, err := sqlite.Open(ctx, dir)
	check(err)
	c, err := chat.NewService(db).CreateConversation(ctx, chat.CreateInput{})
	check(err)
	m := agent.NewManager(db, f.adapter(t))
	in := reviewPlan(t, m, c, false)
	in.TokenLimit = 20000
	run, err := m.StartRun(ctx, in)
	check(err)
	m.Wait()
	check(db.Close())
	for i := range 2 {
		db, err = sqlite.Open(ctx, dir)
		check(err)
		m = agent.NewManager(db, f.adapter(t))
		check(m.RecoverInterrupted(ctx))
		page, e := m.ListWorkspaceTasks(ctx, storage.WorkspaceTaskQuery{State: "review"})
		check(e)
		if len(page.Items) != 1 || page.Items[0].Task.Uncertain != 1 || page.Items[0].Task.Saved != 2 {
			t.Fatal("missing risk or partial results")
		}
		task := page.Items[0].Task.TaskID
		view, e := m.InspectTask(ctx, c.ID, task, run)
		check(e)
		if len(view.Steps) != 4 || view.Steps[1].Checkpoint.State != "uncertain" || view.Steps[0].Wave != view.Steps[3].Wave || view.Steps[2].Wave <= view.Steps[1].Wave || !slices.Equal(view.Steps[2].Needs, []int{1, 2}) || view.Usage.Calls != 3 || view.Usage.Retained != 1088 || view.Usage.Charged != 1134 || view.Usage.ReportedInput+view.Usage.ReportedOutput != 46 {
			t.Fatalf("incorrect graph or accounting %+v", view.Usage)
		}
		trace, e := m.TaskTrace(ctx, c.ID, task, run, 0, 0)
		check(e)
		if trace.Gap != (i == 1) || trace.LastSeq != view.LastSeq || trace.Through != view.LastSeq {
			t.Fatal("bad gap or cursor")
		}
		snapshots := &snapshotStore{Store: db}
		combined, e := agent.NewManager(snapshots).InspectTaskWithTrace(ctx, c.ID, task, run)
		check(e)
		if snapshots.reads != 1 || !reflect.DeepEqual(combined.View, view) || !reflect.DeepEqual(combined.Trace, trace) {
			t.Fatal("inspection and first event page did not share a snapshot")
		}
		var finished int
		for _, event := range trace.Events {
			if event.Kind == storage.EventToolFinished && event.Step == 2 {
				finished++
				if event.BranchID != view.Steps[1].Checkpoint.BranchID || event.BranchID == view.Steps[1].Checkpoint.CallID {
					t.Fatal("misattributed receipt")
				}
			}
		}
		if finished != 1 {
			t.Fatal("missing or duplicated uncertain branch")
		}
		raw, e := json.Marshal([]any{trace, view, page})
		check(e)
		for _, secret := range []string{"result-A", "fixture.secret", "displaySummary", "instructions", "snapshot", "payload"} {
			if strings.Contains(string(raw), secret) {
				t.Fatal("trace disclosed content")
			}
		}
		if _, e = m.TaskTrace(ctx, c.ID, "other", run, 0, 0); e == nil {
			t.Fatal("foreign trace")
		}
		if _, e = m.InspectTask(ctx, "other", task, run); e == nil {
			t.Fatal("foreign inspection")
		}
		if _, e = m.TaskTrace(ctx, c.ID, task, run, 0, view.LastSeq+1); e == nil {
			t.Fatal("future cursor")
		}
		check(db.Close())
		writer, e := sql.Open("sqlite", filepath.Join(dir, "kipivo.db"))
		check(e)
		if i == 0 {
			_, e = writer.ExecContext(ctx, "DELETE FROM run_events WHERE run_id=? AND seq=1", run)
		} else {
			// A partial restore can leave a checkpoint whose producer no
			// longer has matching completion evidence.
			_, e = writer.ExecContext(ctx, "UPDATE model_calls SET status='interrupted' WHERE id=?", view.Steps[0].Checkpoint.CallID)
		}
		check(e)
		check(writer.Close())
	}
	db, err = sqlite.Open(ctx, dir)
	check(err)
	defer db.Close()
	m = agent.NewManager(db, f.adapter(t))
	headers, e := m.ListTasks(ctx, c.ID, "", 1)
	check(e)
	center, e := m.ListWorkspaceTasks(ctx, storage.WorkspaceTaskQuery{})
	check(e)
	if headers.Items[0].Saved != 1 || center.Items[0].Task.Saved != 1 {
		t.Fatal("inconsistent counts for missing producer", headers.Items[0].Saved, center.Items[0].Task.Saved)
	}
	id := headers.Items[0].TaskID
	detail, e := m.GetTask(ctx, c.ID, id, run)
	check(e)
	inspect, e := m.InspectTask(ctx, c.ID, id, run)
	check(e)
	for _, cp := range []storage.TaskCheckpoint{detail.Steps[0].Checkpoint, inspect.Steps[0].Checkpoint} {
		if cp.State != "unavailable" || cp.ArtifactID != "" || cp.ProducerRunID != "" {
			t.Fatal("unverified result shown as saved")
		}
	}
	if f.calls() != [4]int32{1, 1, 0, 1} {
		t.Fatal("history caused a dispatch")
	}
}

func TestWorkspaceCancelUsesDisplayedAttempt(t *testing.T) {
	ctx := t.Context()
	f := &reviewFixture{before: func(_ context.Context, step string) *apperr.Error {
		if step == "B" {
			return apperr.New(apperr.CodeRateLimited, "fixture.limited")
		}
		return nil
	}}
	_, svc, m, _, _, c := openToolTestEnv(t, f.adapter(t))
	first, err := m.StartRun(ctx, reviewPlan(t, m, c, false))
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	req, _ := reviewRequest(t, m, svc, c.ID)
	entered := make(chan struct{})
	release := make(chan struct{})
	defer close(release)
	f.before = func(ctx context.Context, step string) *apperr.Error {
		if step == "B" {
			close(entered)
			select {
			case <-ctx.Done():
				return apperr.New(apperr.CodeRunCancelled, "run.cancelled")
			case <-release:
			}
		}
		return nil
	}
	accepted, err := m.ResumeTask(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("resume did not start")
	}
	if err = m.CancelWorkspaceTask(ctx, c.ID, accepted.TaskID, first); err == nil {
		t.Fatal("stale stop")
	}
	if err = m.CancelWorkspaceTask(ctx, "foreign", accepted.TaskID, accepted.RunID); err == nil {
		t.Fatal("foreign stop")
	}
	if _, err = m.CompareTaskAttempts(ctx, c.ID, accepted.TaskID, 1, 2); err == nil {
		t.Fatal("live comparison")
	}
	page, err := m.ListWorkspaceTasks(ctx, storage.WorkspaceTaskQuery{State: "active"})
	if err != nil || len(page.Items) != 1 || page.Items[0].Task.RunID != accepted.RunID {
		t.Fatal("lost current run", err)
	}
	if err = m.CancelWorkspaceTask(ctx, c.ID, accepted.TaskID, accepted.RunID); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	view, err := m.InspectTask(ctx, c.ID, accepted.TaskID, accepted.RunID)
	if err != nil || view.Status != storage.RunStatusCancelled {
		t.Fatal("failed to stop exact attempt", err)
	}
	if err = m.CancelWorkspaceTask(ctx, c.ID, accepted.TaskID, accepted.RunID); err == nil {
		t.Fatal("stop on terminal run")
	}
}

func checkReplayComparison(t *testing.T, m *agent.Manager, db storage.Store, id, task string, want [4]int) {
	t.Helper()
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	old, err := db.Conversations().Get(ctx, id)
	check(err)
	check(db.Conversations().SaveDraft(ctx, id, "saved draft"))
	counts, err := db.Conversations().Calls(ctx, id, 100)
	check(err)
	spent, err := db.Tasks().Spent(ctx, task)
	check(err)
	diff, err := m.CompareTaskAttempts(ctx, id, task, 0, 0)
	check(err)
	if diff.Before.AttemptNo != 1 || diff.After.AttemptNo != 2 || diff.Before.Usage.Calls != 4 || len(diff.Differences) != 4 || diff.Spent != spent || diff.Before.Usage.Charged+diff.After.Usage.Charged != spent {
		t.Fatal("comparison totals", diff.Before.Usage, diff.After.Usage, diff.Spent)
	}
	var got [4]int
	for i, s := range diff.Before.Steps {
		at := slices.IndexFunc(diff.Differences, func(d agent.TaskDifference) bool { return d.StepID == s.Checkpoint.StepID })
		if at < 0 {
			t.Fatal("missing step", i)
		}
		changes := diff.Differences[at].Changes
		if slices.Contains(changes, "called") {
			got[i]++
		}
		if i == 0 || i == 3 {
			pos := slices.IndexFunc(diff.After.Steps, func(d agent.TaskStepView) bool { return d.Checkpoint.StepID == s.Checkpoint.StepID })
			if pos < 0 || !slices.Contains(changes, "reused") || diff.After.Steps[pos].Checkpoint.ProducerRunID != diff.Before.RunID {
				t.Fatal("missing producer link")
			}
		}
		if i == 1 && ((want[i] == 0 && !slices.Contains(changes, "removed")) || (want[i] == 1 && !slices.Contains(changes, "edited"))) {
			t.Fatal("B", changes)
		}
		if i == 2 && want[1] == 0 && (!slices.Contains(changes, "dependencies") || !slices.Contains(changes, "moved")) {
			t.Fatal("C", changes)
		}
	}
	if got != want {
		t.Fatal("wrong call vector", got)
	}
	for _, numbers := range [][2]int{{1, 1}, {0, 1}, {3, 1}, {-1, 2}} {
		if _, err = m.CompareTaskAttempts(ctx, id, task, numbers[0], numbers[1]); err == nil {
			t.Fatal("invalid pair")
		}
	}
	if _, err = m.CompareTaskAttempts(ctx, "other", task, 1, 2); err == nil {
		t.Fatal("foreign pair")
	}
	current, err := db.Conversations().Get(ctx, id)
	check(err)
	draft, err := db.Conversations().Draft(ctx, id)
	check(err)
	now, err := db.Conversations().Calls(ctx, id, 100)
	check(err)
	if current.SelectionRevision != old.SelectionRevision || *current.ActiveLeafMessageID != *old.ActiveLeafMessageID || draft != "saved draft" || len(now) != len(counts) {
		t.Fatal("comparison mutated conversation")
	}
}
