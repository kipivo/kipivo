package agent_test

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

// Measure the entire step transaction, including writer wait, ledger and events.
// Only the wave owner commits step artifacts.
type timedTaskStore struct {
	storage.Store
	commits []time.Duration
}
type timedTaskTx struct {
	storage.Tx
	step bool
}
type timedTaskRepo struct {
	storage.TaskRepository
	tx *timedTaskTx
}

func (s *timedTaskStore) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	start := time.Now()
	var tx timedTaskTx
	err := s.Store.WithinTx(ctx, func(ctx context.Context, t storage.Tx) error { tx.Tx = t; return fn(ctx, &tx) })
	if tx.step && err == nil {
		s.commits = append(s.commits, time.Since(start))
	}
	return err
}
func (t *timedTaskTx) Tasks() storage.TaskRepository { return timedTaskRepo{t.Tx.Tasks(), t} }
func (r timedTaskRepo) SaveArtifact(ctx context.Context, id string, a storage.TaskArtifact) error {
	r.tx.step = a.StepID != ""
	return r.TaskRepository.SaveArtifact(ctx, id, a)
}

// Older attempts were interrupted before graph creation. This exercises page
// selection and branch lookup independently of the stored artifact sizes.
func seedTaskHistory(ctx context.Context, db storage.Store, c storage.Conversation, plan storage.TaskPlan, n int) error {
	return db.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		for i := 1; i <= n; i++ {
			id := fmt.Sprintf("history-%d", i)
			if err := tx.Messages().Create(ctx, storage.Message{ID: id, ConversationID: c.ID, Position: int64(i), Role: storage.RoleUser, CompletionState: storage.CompletionComplete}); err != nil {
				return err
			}
			r := storage.Run{ID: id, InputMessageID: id, ConversationID: c.ID, ClientRequestID: id, BotID: c.BotID, BotRevision: 1, Trigger: storage.TriggerInteractive, ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID, Status: storage.RunStatusQueued}
			if err := tx.Runs().Create(ctx, r); err != nil {
				return err
			}
			if err := tx.Tasks().CreateAttempt(ctx, storage.TaskAttempt{TaskID: id, RunID: id, InputMessageID: id, ConversationID: c.ID, Number: 1, PlanRevision: plan.Revision, PlanAnchor: plan.Anchor, PolicyVersion: 1, Targets: []byte("[]")}); err != nil {
				return err
			}
			if err := tx.Runs().UpdateStatus(ctx, id, r.Status, storage.RunStatusInterrupted, nil); err != nil {
				return err
			}
		}
		return nil
	})
}

// Run with -benchtime=20x. Each sample uses a new SQLite connection. The
// filesystem cache stays warm. No model traffic or credential reads are needed.
func BenchmarkDurablePlan(b *testing.B) {
	for _, tc := range []struct {
		name                 string
		steps, size, history int
	}{
		{"empty", 0, 0, 0}, {"four", 4, 1024, 0}, {"large", 16, 128 << 10, 0}, {"history", 4, 1024, 999},
	} {
		b.Run(tc.name, func(b *testing.B) {
			ctx := b.Context()
			dir := b.TempDir()
			check := func(err error) {
				b.Helper()
				if err != nil {
					b.Fatal(err)
				}
			}
			db, err := sqlite.Open(ctx, dir)
			check(err)
			c, err := chat.NewService(db).CreateConversation(ctx, chat.CreateInput{})
			check(err)
			fixture := provider.NewFixtureAdapter("", provider.WithFixtureChunks(strings.Repeat("x", tc.size)))
			store := &timedTaskStore{Store: db}
			m := agent.NewManager(store, fixture)
			var source agent.TaskResumeSource
			if tc.steps > 0 {
				steps := make([]storage.PlanStep, tc.steps)
				for i := range steps {
					steps[i].Text = "review"
				}
				plan, err := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, storage.TaskPlan{Goal: "review", Steps: steps})
				check(err)
				check(seedTaskHistory(ctx, db, c, plan, tc.history))
				// Stop after the last T3 to keep the source eligible for local assembly.
				m.SetEventSink(func(e storage.RunEvent) {
					if e.Kind == storage.EventMessageAppended {
						_, err := m.CancelRun(ctx, e.RunID)
						if err != nil {
							b.Error(err)
						}
					}
				})
				target := agent.WorkTarget{ProviderID: fixture.ID(), ModelID: provider.FixtureModelID}
				run, err := m.StartRun(ctx, agent.StartRunInput{ConversationID: c.ID, ClientRequestID: "bench", ExpectedRevision: c.SelectionRevision, Content: "review", ProviderID: target.ProviderID, ModelID: target.ModelID, Work: &agent.WorkOptions{Mode: "plan", Targets: []agent.WorkTarget{target}, PlanRevision: plan.Revision, PlanAnchor: plan.Anchor}})
				check(err)
				m.Wait()
				page, err := m.ListTasks(ctx, c.ID, "", 20)
				check(err)
				if len(page.Items) != min(tc.history+1, 20) || page.Items[0].Saved != tc.steps {
					b.Fatal("missing steps")
				}
				conv, err := db.Conversations().Get(ctx, c.ID)
				check(err)
				source = agent.TaskResumeSource{ConversationID: c.ID, TaskID: page.Items[0].TaskID, SourceRunID: run, ExpectedRevision: conv.SelectionRevision}
			}
			wal, err := os.Stat(filepath.Join(dir, "kipivo.db-wal"))
			check(err)
			check(db.Close())
			data, err := os.Stat(filepath.Join(dir, "kipivo.db"))
			check(err)
			var opens, lists, centers, previews []time.Duration
			b.ResetTimer()
			for range b.N {
				start := time.Now()
				db, err := sqlite.Open(ctx, dir)
				check(err)
				opens = append(opens, time.Since(start))
				m := agent.NewManager(db, fixture)
				start = time.Now()
				_, err = m.ListTasks(ctx, c.ID, "", 20)
				check(err)
				lists = append(lists, time.Since(start))
				start = time.Now()
				page, err := m.ListWorkspaceTasks(ctx, storage.WorkspaceTaskQuery{})
				check(err)
				centers = append(centers, time.Since(start))
				if tc.steps > 0 && (len(page.Items) != min(tc.history+1, 20) || page.Items[0].Task.Saved != tc.steps || page.Items[0].State != "review") {
					if len(page.Items) == 0 {
						b.Fatal("no tasks")
					}
					v := page.Items[0]
					b.Fatalf("workspace: %d items, saved=%d total=%d status=%s state=%s report=%t", len(page.Items), v.Task.Saved, v.Task.Total, v.Task.Status, v.State, v.Task.ReportID != "")
				}
				if tc.steps > 0 {
					start = time.Now()
					p, err := m.PreviewTaskResume(ctx, source)
					check(err)
					if p.NewCalls != 0 {
						b.Fatal("dispatch during assembly")
					}
					previews = append(previews, time.Since(start))
				}
				check(db.Close())
			}
			b.StopTimer()
			b.ReportMetric(float64(data.Size())/1024, "db-KiB")
			b.ReportMetric(float64(wal.Size())/1024, "wal-KiB")
			for name, values := range map[string][]time.Duration{"open": opens, "list": lists, "workspace": centers, "preview": previews, "commit": store.commits} {
				if len(values) == 0 {
					continue
				}
				slices.Sort(values)
				for _, pct := range []int{50, 95} {
					b.ReportMetric(float64(values[(len(values)*pct-1)/100].Microseconds())/1000, fmt.Sprintf("%s-p%d-ms", name, pct))
				}
			}
		})
	}
}
