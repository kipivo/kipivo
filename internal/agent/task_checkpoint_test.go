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

// Fail inside the transaction, after inserting a successful artifact.
type failStepStore struct{ storage.Store }
type failStepTx struct{ storage.Tx }
type failStepRuns struct{ storage.RunRepository }

func (s failStepStore) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	return s.Store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error { return fn(ctx, failStepTx{tx}) })
}
func (t failStepTx) Runs() storage.RunRepository { return failStepRuns{t.Tx.Runs()} }
func (r failStepRuns) AppendEvent(ctx context.Context, e storage.RunEvent) error {
	if e.Kind == storage.EventToolFinished {
		return errors.New("fixture event write failure")
	}
	return r.RunRepository.AppendEvent(ctx, e)
}

func TestCheckpointCommitFailure(t *testing.T) {
	ctx := t.Context()
	f := new(reviewFixture)
	a := f.adapter(t)
	db, _, _, _, _, c := openToolTestEnv(t, a)
	m := agent.NewManager(failStepStore{db}, a)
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
