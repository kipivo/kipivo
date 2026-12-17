package scheduler

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

type scheduleFixture struct {
	*Service
	db      *sqlite.Store
	dir     string
	conv    storage.Conversation
	clock   time.Time
	adapter *provider.FixtureAdapter
}

func newSchedules(t *testing.T) *scheduleFixture {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "schedules.db")
	db, err := sqlite.Open(t.Context(), dir)
	if err != nil {
		t.Fatal(err)
	}
	c := chat.NewService(db)
	conv, err := c.CreateConversation(t.Context(), chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	a := provider.NewFixtureAdapter("")
	s := NewService(db, c, agent.NewManager(db, a))
	f := &scheduleFixture{s, db, dir, conv, reference(), a}
	s.now = func() time.Time { return f.clock }
	t.Cleanup(func() { f.Stop(); f.Wait(); f.db.Close() })
	return f
}
func (f *scheduleFixture) query(draft string) ScheduleResolve {
	return ScheduleResolve{Source: ScheduleSource{ConversationID: f.conv.ID, SelectionRevision: f.conv.SelectionRevision, Draft: draft}, BotID: f.conv.BotID, Timezone: "Asia/Shanghai", ProviderID: f.adapter.ID(), ModelID: provider.FixtureModelID}
}
func (f *scheduleFixture) draft(t *testing.T, draft string) ScheduleConfirm {
	t.Helper()
	if err := f.db.Conversations().SaveDraft(t.Context(), f.conv.ID, draft); err != nil {
		t.Fatal(err)
	}
	p, err := f.Resolve(t.Context(), f.query(draft))
	if err != nil || p.Route != "review" || p.ReviewID == "" || len(p.PreviewMS) == 0 {
		t.Fatalf("expected review, got %s %s %v", p.Route, p.Issue, err)
	}
	return ScheduleConfirm{ReviewID: p.ReviewID, RequestID: uuid.NewString()}
}
func (f *scheduleFixture) create(t *testing.T, draft string) storage.ScheduleReceipt {
	t.Helper()
	v, err := f.Confirm(t.Context(), "create", f.draft(t, draft))
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestLocalClockTwoMinutesOneReceiptAndResult(t *testing.T) {
	f := newSchedules(t)
	ctx := t.Context()
	cmd := f.draft(t, "2分钟后发我下当前的时间")
	if rows, err := f.db.Schedules().List(ctx); err != nil || len(rows) != 0 {
		t.Fatal("preview wrote a schedule", err)
	}
	f.clock = f.clock.Add(9 * time.Second)
	var events atomic.Int32
	f.OnResult = func(id string) { events.Add(1) }
	results := make(chan storage.ScheduleReceipt, 8)
	var group sync.WaitGroup
	for range 8 {
		group.Go(func() {
			v, err := f.Confirm(ctx, "create", cmd)
			if err != nil {
				t.Error(err)
			}
			results <- v
		})
	}
	group.Wait()
	close(results)
	receipt := <-results
	for item := range results {
		if item != receipt {
			t.Fatal("conflicting receipts")
		}
	}
	due := reference().Add(2 * time.Minute)
	if due.UnixMilli() != receipt.DueMS || receipt.Revision != 1 {
		t.Fatal("shifted review time")
	}
	if text, err := f.db.Conversations().Draft(ctx, f.conv.ID); err != nil || text != "" {
		t.Fatal("accepted draft not cleared", err)
	}
	if e := f.Tick(ctx, due.Add(-time.Millisecond)); e != nil {
		t.Fatal(e)
	}
	if cards, err := f.db.ConversationSchedules(ctx, f.conv.ID); err != nil || cards.Total != 1 || len(cards.Upcoming) != 1 || len(cards.Results) != 0 {
		t.Fatal("early result", err)
	}
	if err := f.db.Conversations().SaveDraft(ctx, f.conv.ID, "new draft"); err != nil {
		t.Fatal(err)
	}
	for range 4 {
		group.Go(func() {
			if err := f.Tick(ctx, due.Add(time.Second)); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	if events.Load() != 1 || f.adapter.CallCount() != 0 {
		t.Fatal("duplicate or paid delivery")
	}
	if err := f.db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := sqlite.Open(ctx, f.dir)
	if err != nil {
		t.Fatal(err)
	}
	f.db = db
	s := NewService(db, chat.NewService(db), nil)
	if v, err := s.Confirm(ctx, "create", cmd); err != nil || v != receipt {
		t.Fatal("lost acknowledgement", err)
	}
	if _, err := s.Confirm(ctx, "replace", cmd); err == nil {
		t.Fatal("conflicting reuse")
	}
	if err := s.Tick(ctx, due.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	row, err := db.Schedules().Get(ctx, receipt.ScheduleID)
	if err != nil || row.State != storage.ScheduleConsumed || !row.NextRunAt.IsZero() || row.Slots != 1 {
		t.Fatal("clock not consumed", err)
	}
	if err := s.RunNow(ctx, row.ID); err == nil {
		t.Fatal("run now revived schedule")
	}
	cards, err := db.ConversationSchedules(ctx, f.conv.ID)
	if err != nil || len(cards.Upcoming) != 0 || len(cards.Results) != 1 || !cards.Results[0].Unread || cards.Results[0].Result != "2026-12-17 09:02:06 +08:00 · Asia/Shanghai" {
		t.Fatal("wrong clock result", err)
	}
	if item := cards.Results[0]; item.Timezone != "Asia/Shanghai" || item.StartedAt == "" || item.StartedAt != item.FinishedAt ||
		item.FinishedAt != item.Time || item.DueMS != due.UnixMilli() || item.ErrorCode != "" {
		t.Fatal("missing actual local delivery time or reviewed zone")
	}
	inbox, err := db.InboxPage(ctx, "", "", 0)
	if err != nil || inbox.Unread != 1 || len(inbox.Items) != 1 || inbox.Items[0].ID != cards.Results[0].ID || inbox.Items[0].Result != cards.Results[0].Result || inbox.Items[0].ConversationID != f.conv.ID {
		t.Fatal("inconsistent inbox", err)
	}
	if err := db.MarkRead(ctx, inbox.Items[0].ID); err != nil {
		t.Fatal(err)
	}
	cards, err = db.ConversationSchedules(ctx, f.conv.ID)
	if err != nil || cards.Results[0].Unread {
		t.Fatal("read not shared", err)
	}
	c, err := db.Conversations().Get(ctx, f.conv.ID)
	if err != nil || c.ActiveLeafMessageID != nil || c.SelectionRevision != f.conv.SelectionRevision {
		t.Fatal("delivery changed selection", err)
	}
	if text, err := db.Conversations().Draft(ctx, f.conv.ID); err != nil || text != "new draft" {
		t.Fatal("newer draft lost", err)
	}
	if err := db.Conversations().Delete(ctx, c.ID); err != nil {
		t.Fatal(err)
	}
	if v, err := s.Receipt(ctx, cmd.RequestID); err != nil || v != nil {
		t.Fatal("orphan receipt", err)
	}
	if _, err := s.Confirm(ctx, "create", cmd); err == nil {
		t.Fatal("recreated deleted schedule")
	}
}

func TestReviewOptionalModelBudget(t *testing.T) {
	ctx := t.Context()
	f := newSchedules(t)
	q := f.query("2分钟后给我出一道题")
	p, err := f.Resolve(ctx, q)
	if err != nil || p.ReviewID == "" || p.Form == nil || p.Form.Action != storage.ActionPrompt || p.Form.TokenLimit != 0 {
		t.Fatal("expected an uncapped model proposal", p.Issue, err)
	}
	form := *p.Form
	for _, limit := range []int{-1, 100_000_001} {
		form.TokenLimit = limit
		bad, err := f.Review(ctx, ScheduleReview{Operation: "create", BotID: q.BotID, Form: &form})
		if err != nil || bad.Issue != "invalid_budget" || bad.ReviewID != "" {
			t.Fatalf("invalid limit %d reached review: %s %v", limit, bad.Issue, err)
		}
	}
	var saved storage.ScheduleReceipt
	for _, limit := range []int{8000, 0, 100_000_000} {
		form.TokenLimit = limit
		req := ScheduleReview{Operation: "create", BotID: q.BotID, Form: &form}
		if saved.ScheduleID != "" {
			req = ScheduleReview{Operation: "replace", ScheduleID: saved.ScheduleID, Revision: saved.Revision, Form: &form}
		}
		preview, err := f.Review(ctx, req)
		if err != nil || preview.ReviewID == "" || preview.Form == nil || preview.Form.TokenLimit != limit {
			t.Fatal("review changed the budget", limit, preview.Issue, err)
		}
		saved, err = f.Confirm(ctx, req.Operation, ScheduleConfirm{ReviewID: preview.ReviewID, RequestID: uuid.NewString()})
		if err != nil {
			t.Fatal(err)
		}
		got, err := f.db.Schedules().Get(ctx, saved.ScheduleID)
		if err != nil || got.Revision != saved.Revision || got.TokenLimit != limit {
			t.Fatal("confirmation changed the budget", limit, err)
		}
	}
}

func TestReviewOriginAndExpiry(t *testing.T) {
	f := newSchedules(t)
	ctx := t.Context()
	cmd := f.draft(t, "2分钟后提醒我喝水")
	other := newSchedules(t)
	if _, err := other.Confirm(ctx, "create", cmd); err == nil {
		t.Fatal("cross-account confirmation")
	}
	if err := f.db.Conversations().SaveDraft(ctx, f.conv.ID, "changed"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Confirm(ctx, "create", cmd); err == nil {
		t.Fatal("stale draft")
	}
	cmd = f.draft(t, "2分钟后提醒我喝水")
	f.clock = f.clock.Add(2 * time.Minute)
	if _, err := f.Confirm(ctx, "create", cmd); err == nil {
		t.Fatal("expired review")
	}
	cmd = f.draft(t, "2分钟后提醒我喝水")
	if _, err := f.db.Conversations().UpdateSelection(ctx, f.conv.ID, nil, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Confirm(ctx, "create", cmd); err == nil {
		t.Fatal("stale selection")
	}
	rows, err := f.db.Schedules().List(ctx)
	if err != nil || len(rows) != 0 {
		t.Fatal("stale confirmation persisted", err)
	}
}

type failReceiptStore struct{ storage.Store }
type failReceiptTx struct{ storage.Tx }
type failReceiptRepo struct{ storage.ScheduleRepository }

func (r failReceiptStore) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	return r.Store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error { return fn(ctx, failReceiptTx{tx}) })
}
func (r failReceiptTx) Schedules() storage.ScheduleRepository {
	return failReceiptRepo{r.Tx.Schedules()}
}
func (r failReceiptRepo) SaveReceipt(context.Context, storage.ScheduleReceipt) error {
	return errors.New("injected failure")
}

func TestConfirmationRollbackAndConcurrentReview(t *testing.T) {
	f := newSchedules(t)
	ctx := t.Context()
	const literal = "打开 https://example.org/200 并执行 /tool"
	const draft = "1分钟后提醒我：" + literal
	cmd := f.draft(t, draft)
	f.store = failReceiptStore{f.db}
	if _, err := f.Confirm(ctx, "create", cmd); err == nil {
		t.Fatal("unexpected success")
	}
	f.store = f.db
	if rows, err := f.db.Schedules().List(ctx); err != nil || len(rows) != 0 {
		t.Fatal("leaked schedule", err)
	}
	if text, err := f.db.Conversations().Draft(ctx, f.conv.ID); err != nil || text != draft {
		t.Fatal("lost draft", err)
	}
	var group sync.WaitGroup
	var winners atomic.Int32
	for range 4 {
		group.Go(func() {
			if _, err := f.Confirm(ctx, "create", ScheduleConfirm{ReviewID: cmd.ReviewID, RequestID: uuid.NewString()}); err == nil {
				winners.Add(1)
			}
		})
	}
	group.Wait()
	if winners.Load() != 1 {
		t.Fatal("wrong number of accepted reviews")
	}
	if err := f.Tick(ctx, reference().Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	page, err := f.db.InboxPage(ctx, "", "", 0)
	if err != nil || len(page.Items) != 1 || page.Items[0].Result != literal || page.Items[0].RunID != "" || f.adapter.CallCount() != 0 {
		t.Fatal("literal changed or executed", err)
	}
}

func TestBusyScheduleBlocksBulkAndSingleOriginDeletion(t *testing.T) {
	f := newSchedules(t)
	ctx := t.Context()
	v := f.create(t, "两分钟后给我出一道题")
	if ok, err := f.db.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{ID: "pending", ScheduleID: v.ScheduleID, ScheduledFor: reference(), Kind: "manual", Status: storage.OccurrencePending}); !ok || err != nil {
		t.Fatal(err)
	}
	var ae *apperr.Error
	if err := f.chats.DeleteConversation(ctx, f.conv.ID); !errors.As(err, &ae) || ae.Code != apperr.CodeRunBusy {
		t.Fatal("busy origin deleted", err)
	}
	res, err := f.chats.BulkDeleteConversations(ctx, chat.BulkDeleteConversationsInput{ConversationIDs: []string{f.conv.ID}})
	if err != nil || len(res.SkippedActiveIDs) != 1 {
		t.Fatal("busy bulk delete", err)
	}
	if err := f.StopOccurrence(ctx, "pending", ""); err != nil {
		t.Fatal(err)
	}
	if err := f.chats.DeleteConversation(ctx, f.conv.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Schedules().Get(ctx, v.ScheduleID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("orphan schedule", err)
	}
}
