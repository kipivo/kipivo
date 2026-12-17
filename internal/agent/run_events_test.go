package agent_test

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/tools"
)

// A subscriber should see precisely the committed tail even when the writer
// loses its acknowledgement. No worker may leave a conversation permanently busy.
func checkRunEvents(t *testing.T, db storage.Store, id string, live []storage.RunEvent) storage.Run {
	t.Helper()
	ctx := t.Context()
	r, err := db.Runs().Get(ctx, id)
	if err != nil || !r.Status.IsTerminal() {
		t.Fatal("worker abandoned run", r.Status, err)
	}
	events, err := db.Runs().ListEventsAfter(ctx, id, 0)
	if err != nil || int64(len(events)) != r.LastSeq || len(events) != len(live) || len(events) < 2 {
		t.Fatal("inconsistent event counts", r.LastSeq, len(events), len(live), err)
	}
	for i, ev := range events {
		if ev.Seq != int64(i+1) || ev.Seq != live[i].Seq || ev.Kind != live[i].Kind || live[i].RunID != id {
			t.Fatal("noncontiguous or uncommitted event", i, ev.Seq, ev.Kind, live[i].Seq, live[i].Kind)
		}
		switch ev.Kind {
		case storage.EventRunCompleted, storage.EventRunFailed, storage.EventRunCancelled, storage.EventRunInterrupted:
			if i != len(events)-1 {
				t.Fatal("writes after terminal event")
			}
		default:
			if i == len(events)-1 {
				t.Fatal("missing terminal event")
			}
		}
	}
	msgs, err := db.Messages().ListByConversation(ctx, r.ConversationID)
	if err != nil {
		t.Fatal(err)
	}
	for _, msg := range msgs {
		if msg.CompletionState == storage.CompletionPending {
			t.Fatal("orphaned assistant message")
		}
	}
	return r
}

func TestRunEventStorageFailures(t *testing.T) {
	for _, tc := range []struct {
		name, trigger string
		calls         int
	}{
		{"claim", "BEFORE UPDATE OF status ON runs WHEN OLD.status='queued' AND NEW.status='running'", 0},
		{"advance cursor", "BEFORE UPDATE OF last_seq ON runs WHEN EXISTS(SELECT 1 FROM run_events WHERE run_id=NEW.id AND seq=NEW.last_seq AND kind='run.usage')", 1},
		{"deny tool", "BEFORE INSERT ON run_events WHEN NEW.kind='tool.finished'", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			dir := t.TempDir()
			db, err := sqlite.Open(ctx, dir)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			// Inject a real statement failure, including between INSERT and
			// the run watermark update, in a disposable database only.
			conn, err := sql.Open("sqlite", filepath.Join(dir, "kipivo.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			if _, err = conn.ExecContext(ctx, "CREATE TRIGGER fault "+tc.trigger+" BEGIN SELECT RAISE(ABORT, 'test failure'); END"); err != nil {
				t.Fatal(err)
			}
			c, err := chat.NewService(db).CreateConversation(ctx, chat.CreateInput{})
			if err != nil {
				t.Fatal(err)
			}
			eval := permissions.NewEvaluator(db.GrantStore())
			if err := eval.RevokeBotCapability(ctx, c.BotID, storage.TriggerInteractive, tools.CapWebSearch); err != nil {
				t.Fatal(err)
			}
			a := &approvalSourceProvider{scriptedToolAdapter: &scriptedToolAdapter{id: "scripted"}}
			exec := tools.NewFixtureWebExecutor()
			m := agent.NewManager(db, a)
			defer m.Shutdown(context.Background())
			m.SetToolRuntime(tools.NewDefaultRegistry(nil), eval, exec)
			var live []storage.RunEvent
			m.SetEventSink(func(e storage.RunEvent) {
				live = append(live, e)
				if e.Kind == storage.EventApprovalRequired {
					if err := m.ResolveApproval(ctx, e.RunID, "probe", permissions.ChoiceDeny, nil); err != nil {
						t.Error(err)
					}
				}
			})
			id, err := m.StartRun(ctx, agent.StartRunInput{ClientRequestID: "request", ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, Content: "test", ProviderID: a.ID(), ModelID: "model"})
			if err != nil {
				t.Fatal(err)
			}
			m.Wait()
			if len(a.requests) != tc.calls || exec.TotalDispatches() != 0 {
				t.Fatal("dispatch after a failed write", len(a.requests), exec.TotalDispatches())
			}
			r := checkRunEvents(t, db, id, live)
			if r.Status != storage.RunStatusFailed || r.ErrorCode == nil || *r.ErrorCode != apperr.CodeStorageUnavailable {
				t.Fatal("missing storage failure", r.Status, r.ErrorCode)
			}
		})
	}
}

func TestRunSettlementFaults(t *testing.T) {
	for _, tc := range []struct {
		name               string
		event              storage.RunEventKind
		lostAck, scheduled bool
		want               storage.RunStatus
	}{
		{"chat terminal rollback", storage.EventRunCompleted, false, false, storage.RunStatusInterrupted},
		{"chat terminal committed", storage.EventRunCompleted, true, false, storage.RunStatusCompleted},
		{"chat text committed", storage.EventMessageAppended, true, false, storage.RunStatusInterrupted},
		{"schedule terminal rollback", storage.EventRunCompleted, false, true, storage.RunStatusInterrupted},
		{"schedule terminal committed", storage.EventRunCompleted, true, true, storage.RunStatusCompleted},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			a := provider.NewFixtureAdapter("", provider.WithFixtureChunks("text"))
			db, _, _, _, _, c := openToolTestEnv(t, a)
			m := agent.NewManager(eventFaultStore{db, tc.event, tc.lostAck}, a)
			defer m.Shutdown(context.Background())
			var live []storage.RunEvent
			m.SetEventSink(func(e storage.RunEvent) { live = append(live, e) })
			start := func() (string, error) {
				return m.StartRun(ctx, agent.StartRunInput{ClientRequestID: "request", ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, Content: "test", ProviderID: a.ID(), ModelID: provider.FixtureModelID})
			}
			if tc.scheduled {
				s := storage.Schedule{ID: "scheduled", OriginConversationID: c.ID, BotID: c.BotID, Prompt: "test", ProviderID: a.ID(), ModelID: provider.FixtureModelID, Action: storage.ActionPrompt, TokenLimit: 1000}
				spec, err := m.ResolveScheduledModel(ctx, s)
				if err != nil {
					t.Fatal(err)
				}
				s.ConfigHash, err = agent.ScheduleConfig(ctx, db, s, spec)
				if err != nil {
					t.Fatal(err)
				}
				if err = db.Schedules().Create(ctx, s); err != nil {
					t.Fatal(err)
				}
				ok, err := db.Schedules().CreateOccurrence(ctx, storage.ScheduleOccurrence{ID: "occ", ScheduleID: s.ID, ScheduledFor: time.Now(), Status: storage.OccurrencePending})
				if err != nil || !ok {
					t.Fatal("missing occurrence", err)
				}
				start = func() (string, error) { return m.StartScheduled(ctx, "occ") }
			}
			id, err := start()
			if err != nil {
				t.Fatal(err)
			}
			m.Wait()
			r := checkRunEvents(t, db, id, live)
			if r.Status != tc.want {
				t.Fatal("incorrect settlement", r.Status)
			}
			again, err := start()
			m.Wait()
			if err != nil || again != id || a.CallCount() != 1 {
				t.Fatal("lost receipt or repeated dispatch", err, a.CallCount())
			}
		})
	}
}

func TestLostToolReceiptNeverDispatchesAgain(t *testing.T) {
	ctx := t.Context()
	a := &approvalSourceProvider{scriptedToolAdapter: &scriptedToolAdapter{id: "scripted"}}
	db, _, _, eval, exec, c := openToolTestEnv(t, a)
	m := agent.NewManager(eventFaultStore{db, storage.EventToolFinished, true}, a)
	defer m.Shutdown(context.Background())
	m.SetToolRuntime(tools.NewDefaultRegistry(nil), eval, exec)
	var live []storage.RunEvent
	m.SetEventSink(func(e storage.RunEvent) { live = append(live, e) })
	in := agent.StartRunInput{ClientRequestID: "tool", ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, Content: "test", ProviderID: a.ID(), ModelID: "model", WebScope: "search"}
	id, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	r := checkRunEvents(t, db, id, live)
	if r.Status != storage.RunStatusInterrupted || live[len(live)-2].Kind != storage.EventToolFinished {
		t.Fatal("lost committed tool outcome", r.Status)
	}
	again, err := m.StartRun(ctx, in)
	m.Wait()
	if err != nil || again != id || len(a.requests) != 1 || exec.TotalDispatches() != 1 {
		t.Fatal("repeated model or tool after lost acknowledgement", err, len(a.requests), exec.TotalDispatches())
	}
}

func TestRunDeltaFailureOverridesProviderSuccess(t *testing.T) {
	// The adapter ignores the error returned by the text callback. The run
	// owner still knows that it could not persist this answer.
	ctx := t.Context()
	a := &piRecordingAdapter{scriptedToolAdapter: &scriptedToolAdapter{id: "scripted"}}
	db, _, _, _, _, c := openToolTestEnv(t, a)
	m := agent.NewManager(eventFaultStore{db, storage.EventMessageAppended, false}, a)
	defer m.Shutdown(context.Background())
	var live []storage.RunEvent
	m.SetEventSink(func(e storage.RunEvent) { live = append(live, e) })
	id, err := m.StartRun(ctx, agent.StartRunInput{ClientRequestID: "delta", ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, Content: "test", ProviderID: a.ID(), ModelID: "model"})
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	r := checkRunEvents(t, db, id, live)
	if r.Status != storage.RunStatusFailed || r.ErrorCode == nil || *r.ErrorCode != apperr.CodeStorageUnavailable || len(a.requests) != 1 {
		t.Fatal("failed text write was reported as successful", r.Status)
	}
}
