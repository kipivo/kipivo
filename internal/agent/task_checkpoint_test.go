package agent_test

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

// Fail a write inside the transaction or lose its acknowledgement after commit.
type eventFaultStore struct {
	storage.Store
	event       storage.RunEventKind
	afterCommit bool
}
type eventFaultTx struct {
	storage.Tx
	runs storage.RunRepository
}
type eventFaultRuns struct {
	storage.RunRepository
	fault   eventFaultStore
	matched bool
}

func (s eventFaultStore) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	var runs *eventFaultRuns
	err := s.Store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		runs = &eventFaultRuns{RunRepository: tx.Runs(), fault: s}
		return fn(ctx, eventFaultTx{tx, runs})
	})
	if err == nil && runs.matched && s.afterCommit {
		return errors.New("fixture acknowledgement lost")
	}
	return err
}
func (t eventFaultTx) Runs() storage.RunRepository { return t.runs }
func (r *eventFaultRuns) AppendEvent(ctx context.Context, e storage.RunEvent) error {
	if e.Kind == r.fault.event {
		r.matched = true
		if !r.fault.afterCommit {
			return errors.New("fixture event write failure")
		}
	}
	return r.RunRepository.AppendEvent(ctx, e)
}

func TestTaskSettlementFaults(t *testing.T) {
	for _, tc := range []struct {
		kind storage.RunEventKind
		ack  bool
	}{
		{storage.EventRunStarted, true},
		{storage.EventToolRequested, true},
		{storage.EventToolFinished, true},
		{storage.EventMessageAppended, true},
		{storage.EventRunCompleted, true},
		{storage.EventRunCompleted, false},
	} {
		name := string(tc.kind) + "/lost-receipt"
		if !tc.ack {
			name = string(tc.kind) + "/write-failure"
		}
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			f := new(reviewFixture)
			a := f.adapter(t)
			db, svc, _, _, _, c := openToolTestEnv(t, a)
			m := agent.NewManager(eventFaultStore{db, tc.kind, tc.ack}, a)
			defer m.Shutdown(context.Background())
			var delivered []storage.RunEvent
			m.SetEventSink(func(e storage.RunEvent) { delivered = append(delivered, e) })
			in := reviewPlan(t, m, c, false)
			id, err := m.StartRun(ctx, in)
			if err != nil {
				t.Fatal(err)
			}
			m.Wait()
			r, err := db.Runs().Get(ctx, id)
			if err != nil || !r.Status.IsTerminal() {
				t.Fatal("worker abandoned active run", r.Status, err)
			}
			events, err := db.Runs().ListEventsAfter(ctx, id, 0)
			if err != nil || int64(len(events)) != r.LastSeq {
				t.Fatal("event count", err)
			}
			// Readers in other windows need the admission event as well.
			// Every notification must match a durable event in this run.
			if len(delivered) != len(events) {
				t.Fatal("incomplete live event tail", len(delivered), len(events))
			}
			for i, e := range events {
				if e.Seq != delivered[i].Seq || e.Kind != delivered[i].Kind {
					t.Fatal("inconsistent live event", e.Seq)
				}
				if e.Seq != int64(i+1) {
					t.Fatal("sequence gap", e.Seq)
				}
			}
			msgs, err := db.Messages().ListByConversation(ctx, c.ID)
			if err != nil {
				t.Fatal(err)
			}
			for _, msg := range msgs {
				if msg.CompletionState == storage.CompletionPending {
					t.Fatal("orphaned message")
				}
			}
			if tc.kind == storage.EventRunStarted || tc.kind == storage.EventRunCompleted && tc.ack {
				again, err := m.StartRun(ctx, in)
				if err != nil || again != id || r.Status != storage.RunStatusCompleted || f.calls() != [4]int32{1, 1, 1, 1} {
					t.Fatal("duplicate or lost execution", err, r.Status, f.calls())
				}
				return
			}
			req, preview := reviewRequest(t, m, svc, c.ID)
			switch tc.kind {
			case storage.EventToolRequested:
				if preview.NewCalls != 4 || f.calls() != [4]int32{} {
					t.Fatal("dispatched despite request error")
				}
			case storage.EventToolFinished:
				if preview.NewCalls == 4 || f.calls()[2] != 0 {
					t.Fatal("lost result or launched dependent")
				}
			default:
				if preview.NewCalls != 0 {
					t.Fatal("repeated paid work")
				}
				// Simulate losing the resume admission receipt too. A repeat
				// must point at the same worker, with no new provider calls.
				resumer := agent.NewManager(eventFaultStore{db, storage.EventRunStarted, true}, a)
				defer resumer.Shutdown(context.Background())
				accepted, err := resumer.ResumeTask(ctx, req)
				if err != nil || accepted.AttemptNo != 2 {
					t.Fatal("missing admission", err)
				}
				again, err := resumer.ResumeTask(ctx, req)
				if err != nil || again != accepted {
					t.Fatal("duplicate resume", err)
				}
				resumer.Wait()
				d, err := resumer.GetTask(ctx, c.ID, accepted.TaskID, accepted.RunID)
				if err != nil || d.ReportID == "" || f.calls() != [4]int32{1, 1, 1, 1} {
					t.Fatal("failed local assembly", err, f.calls())
				}
			}
		})
	}
}

func TestTaskRecoveryRejectsLiveWorker(t *testing.T) {
	ctx := t.Context()
	f := new(reviewFixture)
	db, _, m, _, _, c := openToolTestEnv(t, f.adapter(t))
	f.before = func(_ context.Context, step string) *apperr.Error {
		if step == "C" && m.RecoverInterrupted(ctx) == nil {
			t.Error("recovered a live worker")
		}
		return nil
	}
	id, err := m.StartRun(ctx, reviewPlan(t, m, c, false))
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	r, err := db.Runs().Get(ctx, id)
	if err != nil || r.Status != storage.RunStatusCompleted || f.calls() != [4]int32{1, 1, 1, 1} {
		t.Fatal("damaged live task", err, r.Status, f.calls())
	}
}

func TestCheckpointCommitFailure(t *testing.T) {
	ctx := t.Context()
	f := new(reviewFixture)
	a := f.adapter(t)
	db, _, _, _, _, c := openToolTestEnv(t, a)
	m := agent.NewManager(eventFaultStore{db, storage.EventToolFinished, false}, a)
	in := reviewPlan(t, m, c, false)
	id, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	h, err := db.Tasks().List(ctx, c.ID, "", 1)
	if err != nil || len(h) != 1 || h[0].Saved != 0 || h[0].Uncertain == 0 || h[0].Status != storage.RunStatusFailed || f.calls()[2] != 0 {
		t.Fatal("failed write allowed progress", err)
	}
	events, err := db.Runs().ListEventsAfter(ctx, id, 0)
	if err != nil {
		t.Fatal(err)
	}
	for i, e := range events {
		if e.Seq != int64(i+1) || e.Kind == storage.EventToolFinished || e.Kind == storage.EventUsage {
			t.Fatal("partially committed result", e.Kind)
		}
	}
}

func TestTaskRestartAtLocalBoundaries(t *testing.T) {
	const key = "KIPIVO_TEST_TASK_EXIT"
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	if dir := os.Getenv(key); dir != "" {
		db, err := sqlite.Open(ctx, dir)
		if err != nil {
			t.Fatal(err)
		}
		m := agent.NewManager(db, new(reviewFixture).adapter(t))
		c, err := chat.NewService(db).CreateConversation(ctx, chat.CreateInput{})
		if err != nil {
			t.Fatal(err)
		}
		var finished int
		m.SetEventSink(func(e storage.RunEvent) {
			if e.Kind == storage.EventToolFinished {
				finished++
			}
			if (e.Kind == storage.EventToolFinished && finished < 4) || string(e.Kind) != os.Getenv("KIPIVO_TEST_EXIT_EVENT") {
				return
			}
			os.Exit(42)
		})
		if _, err = m.StartRun(ctx, reviewPlan(t, m, c, false)); err != nil {
			t.Fatal(err)
		}
		m.Wait()
		t.Fatal("missing exit barrier")
	}
	for _, e := range []storage.RunEventKind{storage.EventToolRequested, storage.EventToolFinished, storage.EventMessageAppended} {
		t.Run(string(e), func(t *testing.T) {
			dir := t.TempDir()
			cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestTaskRestartAtLocalBoundaries$")
			cmd.Env = append(os.Environ(), key+"="+dir, "KIPIVO_TEST_EXIT_EVENT="+string(e))
			if err := cmd.Run(); err == nil || cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 42 {
				t.Fatal("exit failed", err)
			}
			db, err := sqlite.Open(ctx, dir)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			f := new(reviewFixture)
			m := agent.NewManager(db, f.adapter(t))
			if err = m.RecoverInterrupted(ctx); err != nil {
				t.Fatal(err)
			}
			r, err := db.Runs().FindByClientRequest(ctx, "work")
			if err != nil || r == nil {
				t.Fatal("missing source", err)
			}
			items, err := m.ListWorkspaceTasks(ctx, storage.WorkspaceTaskQuery{State: "review"})
			if err != nil || len(items.Items) != 1 || items.Items[0].Task.RunID != r.ID || items.Items[0].Task.ReportID != "" {
				t.Fatal("unreported run not discoverable", err)
			}
			req, p := reviewRequest(t, m, chat.NewService(db), r.ConversationID)
			var want [4]int32
			if e == storage.EventToolRequested {
				want = [4]int32{1, 1, 1, 1}
				if p.Spent != 0 || p.NewCalls != 4 {
					t.Fatal("precharge before dispatch")
				}
			} else if p.NewCalls != 0 {
				t.Fatal("repeated work")
			}
			if len(p.UnknownCalls) > 0 || f.calls() != [4]int32{} {
				t.Fatal("calls during recovery")
			}
			if _, err = m.ResumeTask(ctx, req); err != nil {
				t.Fatal(err)
			}
			m.Wait()
			d, err := m.GetTask(ctx, r.ConversationID, req.Source.TaskID, "")
			if err != nil || f.calls() != want || d.ReportID == "" {
				t.Fatal("incorrect continuation", err, f.calls())
			}
			msgs, err := db.Messages().ListByConversation(ctx, r.ConversationID)
			if err != nil || e == storage.EventMessageAppended && (len(msgs) != 3 || msgs[1].ID == d.ReportMessageID) {
				t.Fatal("lost interrupted sibling", err)
			}
		})
	}
}

func TestTaskAvailability(t *testing.T) {
	ctx := t.Context()
	f := new(reviewFixture)
	a := f.adapter(t)
	db, svc, _, _, _, c := openToolTestEnv(t, a)
	t.Setenv("KIPIVO_DISABLE_TASK_RESUME", "1")
	m := agent.NewManager(db, a)
	f.before = func(context.Context, string) *apperr.Error {
		return apperr.New(apperr.CodeRateLimited, "fixture.limited")
	}
	in := reviewPlan(t, m, c, false)
	id, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	t.Setenv("KIPIVO_DISABLE_TASK_RESUME", "0")
	t.Setenv("KIPIVO_DISABLE_PLAN_TASKS", "1")
	n := agent.NewManager(db, a)
	req, _ := reviewRequest(t, n, svc, c.ID)
	if _, err = m.ResumeTask(ctx, req); err == nil {
		t.Fatal("resume not suspended")
	}
	if _, err = m.GetTask(ctx, c.ID, req.Source.TaskID, ""); err != nil {
		t.Fatal("read disabled")
	}
	if same, err := n.StartRun(ctx, in); err != nil || same != id {
		t.Fatal("failed original receipt")
	}
	in.ClientRequestID = "new"
	in.ExpectedRevision = req.Source.ExpectedRevision
	if _, err = n.StartRun(ctx, in); err == nil {
		t.Fatal("task creation not suspended")
	}
	f.before = nil
	if _, err = n.ResumeTask(ctx, req); err != nil {
		t.Fatal("resume blocked", err)
	}
	n.Wait()
}

// Pause after admission commits. Let cancellation observe a queue entry
// without a worker, then let the worker start before cancellation writes.
type handoffStore struct {
	storage.Store
	start, cancel       context.Context
	queued              chan string
	cancelling, running chan struct{}
}

func (s handoffStore) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	if ctx == s.cancel {
		close(s.cancelling)
		select {
		case <-s.running:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	err := s.Store.WithinTx(ctx, fn)
	if ctx == s.start && err == nil {
		run, err := s.Runs().FindByClientRequest(ctx, "work")
		if err != nil || run == nil {
			return err
		}
		s.queued <- run.ID
		select {
		case <-s.cancelling:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return err
}

func TestTaskCancelDuringHandoff(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), 10*time.Second)
	defer stop()
	start, endStart := context.WithCancel(ctx)
	defer endStart()
	f := new(reviewFixture)
	a := f.adapter(t)
	db, _, _, _, _, c := openToolTestEnv(t, a)
	s := handoffStore{db, start, ctx, make(chan string, 1), make(chan struct{}), make(chan struct{})}
	m := agent.NewManager(s, a)
	defer m.Shutdown(context.Background())
	done := make(chan struct{})
	f.before = func(child context.Context, step string) *apperr.Error {
		if step == "A" {
			close(s.running)
			select {
			case <-child.Done():
			case <-done:
			case <-ctx.Done():
			}
		}
		return nil
	}
	in := reviewPlan(t, m, c, false)
	started := make(chan error, 1)
	go func() { _, err := m.StartRun(start, in); started <- err }()
	var id string
	select {
	case id = <-s.queued:
	case err := <-started:
		t.Fatal("admission bypassed barrier", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	// A duplicate command can return its receipt before the winning
	// admission has installed the worker. Its watcher must stay attached.
	sub, err := m.WatchRun(ctx, id, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Close()
	if e := <-sub.Events(); e.Kind != storage.EventRunStarted || e.Seq != 1 {
		t.Fatal("missing admission event")
	}
	if err := m.RecoverInterrupted(ctx); err == nil {
		t.Error("recovered an admission before worker registration")
	}
	status, err := m.CancelRun(ctx, id)
	close(done)
	if err != nil || status != storage.RunStatusCancelled {
		t.Error("cancellation was lost", status, err)
	}
	if err = <-started; err != nil {
		t.Fatal(err)
	}
	m.Wait()
	r, err := db.Runs().Get(ctx, id)
	if err != nil || r.Status != storage.RunStatusCancelled || f.calls()[2] != 0 {
		t.Fatal("incorrect final state", r.Status, f.calls(), err)
	}
	seq := int64(1)
	var kind storage.RunEventKind
	for e := range sub.Events() {
		seq++
		if e.Seq != seq || e.RunID != id {
			t.Fatal("noncontiguous handoff", e.Seq, seq)
		}
		kind = e.Kind
	}
	if seq != r.LastSeq || kind != storage.EventRunCancelled {
		t.Fatal("watcher detached at handoff", seq, r.LastSeq, kind)
	}
}
