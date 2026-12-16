package chat_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func BenchmarkConversationSnapshot(b *testing.B) {
	for _, chunks := range []int{1, 100} {
		b.Run(fmt.Sprintf("chunks=%d", chunks), func(t *testing.B) {
			dir := t.TempDir()
			ctx := t.Context()
			db, e := sqlite.Open(ctx, dir)
			if e != nil {
				t.Fatal(e)
			}

			svc := chat.NewService(db)

			c, e := svc.CreateConversation(ctx, chat.CreateInput{})
			if e != nil {
				t.Fatal(e)
			}
			e = db.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
				var prev *string
				for i := 0; i < 100; i++ {
					u := fmt.Sprintf("%s-u%d", c.ID, i)
					r := fmt.Sprintf("%s-r%d", c.ID, i)
					a := fmt.Sprintf("%s-a%d", c.ID, i)
					if err := tx.Messages().Create(ctx, storage.Message{ID: u, ConversationID: c.ID, ParentMessageID: prev, Role: storage.RoleUser, Position: int64(2*i + 1), CompletionState: storage.CompletionComplete, Parts: []storage.MessagePart{{Kind: storage.PartKindText, Content: "fixture"}}}); err != nil {
						return err
					}
					if err := tx.Runs().Create(ctx, storage.Run{ID: r, ConversationID: c.ID, InputMessageID: u, ClientRequestID: r, RequestFingerprint: r, BotID: c.BotID, BotRevision: 1, Trigger: storage.TriggerInteractive, ProviderID: "fixture", ModelID: "fixture-text", Status: storage.RunStatusCompleted}); err != nil {
						return err
					}
					if err := tx.Messages().Create(ctx, storage.Message{ID: a, ConversationID: c.ID, ParentMessageID: &u, Role: storage.RoleAssistant, Position: int64(2*i + 2), ProducingRunID: &r, CompletionState: storage.CompletionComplete, Parts: []storage.MessagePart{{Kind: storage.PartKindText, Content: strings.Repeat("x", 2000)}}}); err != nil {
						return err
					}
					for j := 1; j <= chunks; j++ {
						if err := tx.Runs().AppendEvent(ctx, storage.RunEvent{RunID: r, Seq: int64(j), Kind: storage.EventMessageAppended, Payload: []byte(fmt.Sprintf(`{"text":"%s"}`, strings.Repeat("x", 2000/chunks)))}); err != nil {
							return err
						}
					}
					if err := tx.Runs().AppendEvent(ctx, storage.RunEvent{RunID: r, Seq: int64(chunks + 1), Kind: storage.EventUsage, Payload: []byte("{}")}); err != nil {
						return err
					}
					if err := tx.Runs().AppendEvent(ctx, storage.RunEvent{RunID: r, Seq: int64(chunks + 2), Kind: storage.EventRunCompleted, Payload: []byte("{}")}); err != nil {
						return err
					}
					prev = &a
				}
				_, err := tx.Conversations().UpdateSelection(ctx, c.ID, prev, c.SelectionRevision)
				return err
			})
			if e != nil {
				t.Fatal(e)
			}

			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			db, e = sqlite.Open(ctx, dir)
			if e != nil {
				t.Fatal(e)
			}
			defer db.Close()
			svc = chat.NewService(db)
			read := func() {
				snap, err := svc.GetConversation(ctx, c.ID)
				if err != nil || len(snap.SelectedPath) != 200 || len(snap.ToolEvents) != 100 {
					t.Fatal("snapshot", err)
				}
			}
			start := time.Now()
			read()
			reopened := time.Since(start)
			var times []time.Duration
			for t.Loop() {
				start := time.Now()
				read()
				times = append(times, time.Since(start))
			}
			slices.Sort(times)
			t.ReportMetric(float64(times[(len(times)*95-1)/100].Microseconds()), "warm-p95-us")
			t.ReportMetric(float64(reopened.Microseconds()), "first-us")
		})
	}
}
