package agent

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func admissionFixture(t testing.TB) (*sqlite.Store, storage.Conversation) {
	t.Helper()
	db, err := sqlite.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	c, err := chat.NewService(db).CreateConversation(t.Context(), chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	return db, c
}

func admissionFor(c storage.Conversation) runAdmitter {
	return runAdmitter{fp: "fixture", in: StartRunInput{
		ConversationID: c.ID, ExpectedRevision: c.SelectionRevision,
		ClientRequestID: "send", Content: "next", Intent: IntentSend,
		Trigger: storage.TriggerInteractive, ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID,
	}}
}

func TestAdmissionChecksConversationBeforeBusyRun(t *testing.T) {
	ctx := t.Context()
	db, c := admissionFixture(t)
	if err := db.Schedules().Create(ctx, storage.Schedule{
		ID: "s", BotID: c.BotID, Action: storage.ActionPrompt, TokenLimit: 100, ConfigHash: "hash", ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID,
	}); err != nil {
		t.Fatal(err)
	}
	if ok, err := db.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{
		ID: "o", ScheduleID: "s", ScheduledFor: time.Now(), Status: storage.OccurrencePending,
	}); err != nil || !ok {
		t.Fatal("create occurrence", err)
	}
	worker := admissionFor(c)
	worker.in.ClientRequestID, worker.in.Trigger = "scheduled", storage.TriggerScheduled
	if err := db.WithinTx(ctx, worker.admit); err != nil {
		t.Fatal(err)
	}
	if err := db.Schedules().LinkExecution(ctx, "o", c.ID, worker.runID); err != nil {
		t.Fatal(err)
	}
	page := admissionFor(c)
	err := db.WithinTx(ctx, page.admit)
	if e, ok := errors.AsType[*apperr.Error](err); !ok || e.DisplayKey != "chat.conversation_not_found" || e.RunID != "" {
		t.Fatal("private run must be indistinguishable from an absent conversation", err)
	}
}

func TestAdmissionRejectsTargetsInAnotherConversation(t *testing.T) {
	ctx := t.Context()
	db, c := admissionFixture(t)
	other, err := chat.NewService(db).CreateConversation(ctx, chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Messages().Create(ctx, storage.Message{ID: "elsewhere", ConversationID: other.ID, Role: storage.RoleUser, Position: 1, CompletionState: storage.CompletionComplete}); err != nil {
		t.Fatal(err)
	}
	for _, intent := range []RunIntentKind{IntentRegenerate, IntentEditSend} {
		a := admissionFor(c)
		a.in.Intent, a.in.TargetMessageID = intent, "elsewhere"
		err := db.WithinTx(ctx, a.admit)
		if e, ok := errors.AsType[*apperr.Error](err); !ok || e.DisplayKey != "chat.message_not_found" {
			t.Errorf("%s used a target in another conversation: %v", intent, err)
		}
	}
	if msgs, err := db.Messages().ListByConversation(ctx, c.ID); err != nil || len(msgs) != 0 {
		t.Error("rejected target changed the conversation", err)
	}
}

// Roll back the admission after writing its first event. Every iteration sees
// the same selection, draft and history and never starts a model or worker.
func BenchmarkTurnAdmission(b *testing.B) {
	for _, turns := range []int{1, 100} {
		b.Run(fmt.Sprintf("turns=%d", turns), func(b *testing.B) {
			ctx := b.Context()
			db, c := admissionFixture(b)
			err := db.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
				var parent *string
				for i := range 2 * turns {
					id := fmt.Sprintf("m%d", i)
					text, role := "question", storage.RoleUser
					if i%2 == 1 {
						text, role = strings.Repeat("x", 2000), storage.RoleAssistant
					}
					if err := tx.Messages().Create(ctx, storage.Message{
						ID: id, ConversationID: c.ID, Position: int64(i + 1), ParentMessageID: parent,
						Role: role, CompletionState: storage.CompletionComplete,
						Parts: []storage.MessagePart{{Kind: storage.PartKindText, Content: text}},
					}); err != nil {
						return err
					}
					parent = &id
				}
				var err error
				c.SelectionRevision, err = tx.Conversations().UpdateSelection(ctx, c.ID, parent, c.SelectionRevision)
				return err
			})
			if err != nil {
				b.Fatal(err)
			}
			rollback := errors.New("reset fixture")
			b.ReportAllocs()
			for b.Loop() {
				a := admissionFor(c)
				err := db.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
					if err := a.admit(ctx, tx); err != nil {
						return err
					}
					return rollback
				})
				if !errors.Is(err, rollback) {
					b.Fatal(err)
				}
			}
		})
	}
}
