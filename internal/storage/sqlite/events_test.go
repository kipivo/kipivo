package sqlite

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

func eventFixture(t testing.TB, s *Store, id string) {
	t.Helper()
	runFixture(t, s, id, storage.TriggerInteractive)
}

func runFixture(t testing.TB, s *Store, id string, trigger storage.RunTrigger) {
	t.Helper()
	ctx := t.Context()
	if err := s.Conversations().Create(ctx, storage.Conversation{ID: id}); err != nil {
		t.Fatal(err)
	}
	if err := s.Messages().Create(ctx, storage.Message{ID: id, ConversationID: id, Role: storage.RoleUser, Position: 1, CompletionState: storage.CompletionComplete}); err != nil {
		t.Fatal(err)
	}
	if err := s.Runs().Create(ctx, storage.Run{ID: id, ConversationID: id, InputMessageID: id, ClientRequestID: id, BotID: DefaultBotID, BotRevision: 1, Trigger: trigger, Status: storage.RunStatusRunning}); err != nil {
		t.Fatal(err)
	}
}

func TestRunEventPageAndSnapshot(t *testing.T) {
	s, e := Open(t.Context(), t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	eventFixture(t, s, "r")
	repo := s.Runs()
	appendEvent := func(seq int64, kind storage.RunEventKind, n int) {
		t.Helper()
		if e := repo.AppendEvent(t.Context(), storage.RunEvent{RunID: "r", Seq: seq, Kind: kind, Payload: bytes.Repeat([]byte("x"), n)}); e != nil {
			t.Fatal(e)
		}
	}
	for i := int64(1); i <= 68; i++ {
		appendEvent(i, storage.EventMessageAppended, 1)
	}
	for i, k := range []storage.RunEventKind{storage.EventUsage, storage.EventApprovalRequired, storage.EventToolRequested, storage.EventToolFinished} {
		appendEvent(int64(i)+69, k, 1)
	}
	page := func(after int64, count int, reset bool) {
		t.Helper()
		p, e := repo.EventPage(t.Context(), "r", after)
		data, _ := json.Marshal(p)
		if e != nil || len(data) > 256<<10 || len(p.Events) != count || p.Reset != reset || p.SelectionRevision != 1 || p.LastSeq < after+int64(count) {
			t.Fatalf("after %d count %d reset %t bytes %d err %v", after, len(p.Events), p.Reset, len(data), e)
		}
		for i, item := range p.Events {
			if item.Seq != after+int64(i)+1 {
				t.Fatal("gap")
			}
		}
	}
	page(0, 64, false)
	page(64, 8, false)
	page(72, 0, false)
	appendEvent(73, storage.EventMessageAppended, 110000)
	appendEvent(74, storage.EventMessageAppended, 110000)
	page(72, 1, false)
	page(73, 1, false)
	appendEvent(75, storage.EventMessageAppended, 210000)
	page(74, 0, true)
	appendEvent(76, storage.EventMessageAppended, 280000)
	page(75, 0, true)
	appendEvent(78, storage.EventRunCompleted, 12)
	page(76, 0, true)
	filtered, e := repo.SnapshotEvents(t.Context(), "r")
	if e != nil || len(filtered) != 4 || filtered[0].Seq != 69 || filtered[3].Seq != 72 {
		t.Fatal("snapshot filter", e)
	}
}

// Time the same mixed event transaction with and without the projection index.
func BenchmarkEventWrites(b *testing.B) {
	for _, index := range []bool{false, true} {
		b.Run(fmt.Sprintf("index=%t", index), func(b *testing.B) {
			ctx := b.Context()
			s, e := Open(ctx, b.TempDir())
			if e != nil {
				b.Fatal(e)
			}
			defer s.Close()
			if !index {
				if _, e := s.db.ExecContext(ctx, "DROP INDEX idx_snapshot_event"); e != nil {
					b.Fatal(e)
				}
			}
			eventFixture(b, s, "r")
			var seq int64
			var times []time.Duration
			for b.Loop() {
				start := time.Now()
				err := s.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
					for j := range 102 {
						kind := storage.EventMessageAppended
						if j == 100 {
							kind = storage.EventUsage
						}
						if j == 101 {
							kind = storage.EventRunCompleted
						}
						seq++
						if err := tx.Runs().AppendEvent(ctx, storage.RunEvent{RunID: "r", Seq: seq, Kind: kind, Payload: []byte("{}"), CreatedAt: time.Now()}); err != nil {
							return err
						}
					}
					return nil
				})
				if err != nil {
					b.Fatal(err)
				}
				times = append(times, time.Since(start))
			}
			slices.Sort(times)
			b.ReportMetric(float64(times[(len(times)*95-1)/100].Microseconds()), "batch-p95-us")
			if index {
				var size int64
				if e := s.db.QueryRowContext(ctx, "SELECT coalesce(sum(pgsize),0) FROM dbstat WHERE name='idx_snapshot_event'").Scan(&size); e == nil {
					b.ReportMetric(float64(size), "index-B")
				}
			}
		})
	}
}

func TestEventAndWatermarkCommitTogether(t *testing.T) {
	ctx := t.Context()
	s, err := Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	eventFixture(t, s, "r")
	if _, err := s.db.ExecContext(ctx, `CREATE TEMP TRIGGER reject_watermark
 BEFORE UPDATE OF last_seq ON runs BEGIN SELECT RAISE(ABORT, 'injected failure'); END`); err != nil {
		t.Fatal(err)
	}
	event := storage.RunEvent{RunID: "r", Seq: 1, Kind: storage.EventRunStarted}
	if err := s.Runs().AppendEvent(ctx, event); err == nil {
		t.Fatal("lost watermark update was not reported")
	}
	if events, err := s.Runs().ReplayChunk(ctx, "r", 0); err != nil || len(events) != 0 {
		t.Fatalf("event visible after watermark failure: count=%d err=%v", len(events), err)
	}
	if _, err := s.db.ExecContext(ctx, "DROP TRIGGER reject_watermark"); err != nil {
		t.Fatal(err)
	}
	if err := s.Runs().AppendEvent(ctx, event); err != nil {
		t.Fatalf("retry failed: %v", err)
	}
	if page, err := s.Runs().EventPage(ctx, "r", 0); err != nil || page.LastSeq != 1 || len(page.Events) != 1 {
		t.Fatal("event page and watermark disagree", err)
	}
}

func TestChatReadsExcludePrivateExecutions(t *testing.T) {
	ctx := t.Context()
	s := scheduleFixture(t, map[string]int{"schedule": 0})
	runFixture(t, s, "private", storage.TriggerScheduled)
	if ok, err := s.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{
		ID: "occ", ScheduleID: "schedule", ScheduledFor: time.Now(), Status: storage.OccurrencePending,
	}); err != nil || !ok {
		t.Fatal("create occurrence", err)
	}
	if err := s.Schedules().LinkExecution(ctx, "occ", "private", "private"); err != nil {
		t.Fatal(err)
	}
	if err := s.Runs().AppendEvent(ctx, storage.RunEvent{RunID: "private", Seq: 1, Kind: storage.EventMessageAppended, Payload: []byte("{}")}); err != nil {
		t.Fatal(err)
	}
	if err := s.Conversations().StartCall(ctx, storage.ModelCall{ID: "call", RunID: "private", ConversationID: "private"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Runs().EventPage(ctx, "private", 0); err == nil {
		t.Error("chat page exposed an isolated execution")
	}
	if _, err := s.Conversations().Call(ctx, "private", "call"); err == nil {
		t.Error("chat detail exposed an isolated model call")
	}
	if page, err := s.Conversations().CallPage(ctx, "private", ""); err != nil || len(page.Items) > 0 {
		t.Error("chat list exposed isolated model calls", err)
	}
	if events, err := s.Runs().ReplayChunk(ctx, "private", 0); err != nil || len(events) != 1 {
		t.Fatal("internal observer lost the committed event", err)
	}
}
