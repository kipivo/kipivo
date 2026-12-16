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
	ctx := t.Context()
	if err := s.Conversations().Create(ctx, storage.Conversation{ID: id}); err != nil {
		t.Fatal(err)
	}
	if err := s.Messages().Create(ctx, storage.Message{ID: id, ConversationID: id, Role: storage.RoleUser, Position: 1, CompletionState: storage.CompletionComplete}); err != nil {
		t.Fatal(err)
	}
	if err := s.Runs().Create(ctx, storage.Run{ID: id, ConversationID: id, InputMessageID: id, ClientRequestID: id, BotID: DefaultBotID, BotRevision: 1, Trigger: storage.TriggerInteractive, Status: storage.RunStatusRunning}); err != nil {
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
