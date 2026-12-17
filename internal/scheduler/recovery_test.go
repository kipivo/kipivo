package scheduler

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/storage"
)

// Lose the post-commit reply without losing the admission transaction.
type lostReply struct{ *agent.Manager }

type interruptedWatch struct {
	*agent.Manager
	failed bool
}

func (m *interruptedWatch) WatchRun(ctx context.Context, id string, after int64) (agent.Subscription, error) {
	if !m.failed {
		m.failed = true
		return nil, errors.New("temporary subscription failure")
	}
	return m.Manager.WatchRun(ctx, id, after)
}

func TestLostSubscriptionSettlesFromCommittedRunWithoutRelaunch(t *testing.T) {
	f, a, _, _ := setupReports(t)
	runs := &interruptedWatch{Manager: f.runs.(*agent.Manager)}
	f.runs = runs
	v := f.create(t, "1分钟后给我出一道题")
	f.tickAndWait(t, time.UnixMilli(v.DueMS))
	runs.Wait()
	o := f.history(t, v.ScheduleID, 1)[0]
	if !runs.failed || o.Status != storage.OccurrenceCompleted || o.RunID == nil || a.count() != 1 {
		t.Fatal("lost observation left a running occurrence or relaunched the model")
	}
}

func (m lostReply) StartScheduled(ctx context.Context, id string) (string, error) {
	_, err := m.Manager.StartScheduled(ctx, id)
	if err != nil {
		return "", err
	}
	return "", errors.New("lost acknowledgement")
}

func TestLostAdmissionReplyAndRestartUseOnlyTheCommittedLink(t *testing.T) {
	f, a, _, _ := setupReports(t)
	f.runs = lostReply{f.runs.(*agent.Manager)}
	ctx := t.Context()
	v := f.create(t, "1分钟后给我出一道题")
	f.tickAndWait(t, time.UnixMilli(v.DueMS))
	h := f.history(t, v.ScheduleID, 1)[0]
	if h.Status != storage.OccurrenceCompleted || h.RunID == nil || a.count() != 1 {
		t.Fatal("lost or repeated admission")
	}
	if err := f.RecoverInterruptedOccurrences(ctx); err != nil || a.count() != 1 {
		t.Fatal("restart relaunched admitted work", err)
	}
}

func TestPendingRecoveryPagesAndOneReviewedRetry(t *testing.T) {
	f, a, _, _ := setupReports(t)
	ctx := t.Context()
	v := f.create(t, "1分钟后给我出一道题")
	repo := f.db.Schedules()
	row, err := repo.Get(ctx, v.ScheduleID)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate the crash window after the cursor was consumed, before admission.
	for i := range 133 {
		o := storage.ScheduleOccurrence{ID: fmt.Sprintf("orphan-%03d", i), ScheduleID: row.ID, Revision: 1, Kind: "auto", ScheduledFor: row.NextRunAt.Add(-time.Duration(i) * time.Hour), Status: storage.OccurrencePending}
		if ok, err := repo.CreateOccurrence(ctx, o); err != nil || !ok {
			t.Fatal(err)
		}
	}
	if err := repo.Advance(ctx, row, storage.ScheduleConsumed, time.Time{}, 1, nil); err != nil {
		t.Fatal(err)
	}
	f.OnResult = func(string) { t.Error("recovery replayed an alert") }
	if err := f.RecoverInterruptedOccurrences(ctx); err != nil {
		t.Fatal(err)
	}
	page, err := f.db.InboxPage(ctx, "orphan-132", "", 0)
	if err != nil || len(page.Items) == 0 || page.Items[0].ID != "orphan-132" || page.Items[0].Reason != "not_admitted" {
		t.Fatal("a job that never reached admission must not show a possible charge", err)
	}
	if item := page.Items[0]; item.ErrorCode != "RUN_INTERRUPTED" || item.StartedAt != "" || item.FinishedAt == "" {
		t.Fatal("reconciliation lost diagnostics or recorded a fabricated start")
	}
	if rem, err := repo.OpenOccurrences(ctx, ""); err != nil || len(rem) != 0 || a.count() != 0 {
		t.Fatal("unreconciled page", err)
	}
	f.OnResult = nil
	q := ScheduleReview{Operation: "occurrence.retry", ScheduleID: row.ID, Revision: 1, OccurrenceID: "orphan-132"}
	review, err := f.Review(ctx, q)
	if err != nil || review.ReviewID == "" {
		t.Fatal("no retry review", err)
	}
	other, err := f.Review(ctx, q)
	if err != nil {
		t.Fatal(err)
	}
	command := ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: review.ReviewID}
	got, err := f.Confirm(ctx, q.Operation, command)
	if err != nil {
		t.Fatal(err)
	}
	f.Wait()
	if r, err := f.Confirm(ctx, q.Operation, command); err != nil || r != got {
		t.Fatal("retry receipt lost", err)
	}
	if _, err := f.Confirm(ctx, q.Operation, ScheduleConfirm{RequestID: uuid.NewString(), ReviewID: other.ReviewID}); err == nil {
		t.Fatal("second retry allowed")
	}
	if o, err := repo.Occurrence(ctx, got.OccurrenceID); err != nil || o.RetryOf != q.OccurrenceID || o.Status != storage.OccurrenceCompleted || a.count() != 1 {
		t.Fatal("bad link", err)
	}
	if row, err = repo.Get(ctx, row.ID); err != nil || row.State != storage.ScheduleConsumed || !row.NextRunAt.IsZero() || row.Slots != 1 {
		t.Fatal("retry revived automatic work", err)
	}
}

type brokenLink struct{ storage.Store }
type linkTx struct{ storage.Tx }
type linkRepo struct{ storage.ScheduleRepository }

func (s brokenLink) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	return s.Store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error { return fn(ctx, linkTx{tx}) })
}
func (s linkTx) Schedules() storage.ScheduleRepository { return linkRepo{s.Tx.Schedules()} }
func (s linkRepo) LinkExecution(context.Context, string, string, string) error {
	return errors.New("link failure")
}

func TestAtomicAdmissionRollsBackRunAndConversationOnFailedLink(t *testing.T) {
	f := newSchedules(t)
	ctx := t.Context()
	f.runs = agent.NewManager(brokenLink{f.db}, f.adapter)
	v := f.create(t, "1分钟后给我出一道题")
	f.tickAndWait(t, time.UnixMilli(v.DueMS))
	h := f.history(t, v.ScheduleID, 1)[0]
	if h.Status != storage.OccurrenceFailed || h.Reason != "not_admitted" || h.RunID != nil || f.adapter.CallCount() != 0 {
		t.Fatal("provider reached on failed link")
	}
	if r, err := f.db.Runs().FindByClientRequest(ctx, "schedule:"+h.ID); err != nil || r != nil {
		t.Fatal("orphaned run", err)
	}
	if convs, _, err := f.db.Conversations().List(ctx, "", 100); err != nil || len(convs) != 1 {
		t.Fatal("orphan conversation", err)
	}
}
