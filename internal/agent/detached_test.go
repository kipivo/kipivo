package agent_test

import (
	"context"
	"os"
	"os/exec"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

type crashOnAdmission struct{ storage.Store }

func (s crashOnAdmission) WithinTx(ctx context.Context, fn func(context.Context, storage.Tx) error) error {
	var committed *eventFaultRuns
	err := s.Store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		committed = &eventFaultRuns{RunRepository: tx.Runs(), fault: eventFaultStore{event: storage.EventRunStarted, afterCommit: true}}
		return fn(ctx, eventFaultTx{tx, committed})
	})
	if err == nil && committed.matched {
		os.Exit(42)
	}
	return err
}

func TestDetachedAdmissionFailures(t *testing.T) {
	const key = "KIPIVO_TEST_DETACHED_EXIT"
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	req := agent.DetachedRequest{BotID: sqlite.DefaultBotID, RequestID: "b0728f4c-a38d-4a5f-a12c-c8907ea1a633", ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID, Prompt: "fixture"}
	if dir := os.Getenv(key); dir != "" {
		db, err := sqlite.Open(ctx, dir)
		if err != nil {
			t.Fatal(err)
		}
		m := agent.NewManager(crashOnAdmission{db}, provider.NewFixtureAdapter(""))
		_, err = m.StartDetached(ctx, req, false)
		t.Fatal("missed crash", err)
	}
	for _, fault := range []string{"rollback", "lost-ack", "crash"} {
		t.Run(fault, func(t *testing.T) {
			dir := t.TempDir()
			if fault == "crash" {
				cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestDetachedAdmissionFailures$")
				cmd.Env = append(os.Environ(), key+"="+dir)
				if err := cmd.Run(); err == nil || cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 42 {
					t.Fatal("crash fixture", err)
				}
			}
			db, err := sqlite.Open(ctx, dir)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			fixture := provider.NewFixtureAdapter("")
			m := agent.NewManager(db, fixture)
			if fault == "crash" {
				if err = m.RecoverInterrupted(ctx); err != nil {
					t.Fatal(err)
				}
			} else {
				owner := agent.NewManager(eventFaultStore{db, storage.EventRunStarted, fault == "lost-ack"}, fixture)
				_, err = owner.StartDetached(ctx, req, false)
				if (err != nil) != (fault == "rollback") {
					t.Fatal("unexpected admission", err)
				}
				owner.Wait()
			}
			list, err := chat.NewService(db).ListConversations(ctx, chat.ListInput{})
			if err != nil {
				t.Fatal(err)
			}
			receipt, err := m.StartDetached(ctx, req, true)
			if fault == "rollback" {
				if err == nil || len(list.Items) != 0 || fixture.CallCount() != 0 {
					t.Fatal("rollback left work")
				}
				return
			}
			if err != nil || len(list.Items) != 1 || receipt.ConversationID != list.Items[0].ID {
				t.Fatal("lost original receipt", err)
			}
			r, err := db.Runs().Get(ctx, receipt.RunID)
			if err != nil {
				t.Fatal(err)
			}
			calls, err := db.Conversations().Calls(ctx, receipt.ConversationID, 10)
			if err != nil {
				t.Fatal(err)
			}
			if fault == "crash" {
				if r.Status != storage.RunStatusInterrupted || fixture.CallCount() != 0 || len(calls) != 0 {
					t.Fatal("restarted before-launch work")
				}
			} else if r.Status != storage.RunStatusCompleted || fixture.CallCount() != 1 || len(calls) != 1 {
				t.Fatal("incorrect handoff", r.Status)
			}
		})
	}
}

func TestIndependentWatchRunWithStalledClient(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	db, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	chunks := make([]string, 175)
	for i := range chunks {
		chunks[i] = "x"
	}
	entered, release := make(chan struct{}), make(chan struct{})
	fixture := provider.NewFixtureAdapter("", provider.WithFixtureChunks(chunks...), provider.WithBeforeChunk(func(ctx context.Context, i int) error {
		if i == 0 {
			close(entered)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-release:
			}
		}
		return nil
	}))
	m := agent.NewManager(db, fixture)
	req := agent.DetachedRequest{BotID: sqlite.DefaultBotID, RequestID: uuid.NewString(), ProviderID: provider.FixtureProviderID, ModelID: provider.FixtureModelID, Prompt: "fixture"}
	receipt, err := m.StartDetached(ctx, req, false)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	watch := func(from int64) agent.Subscription {
		sub, err := m.WatchRun(ctx, receipt.RunID, from)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(sub.Close)
		return sub
	}
	stalled, fast := watch(0), watch(0)
	watch(0).Close()
	close(release)
	read := func(sub agent.Subscription) []int64 {
		var out []int64
		for e := range sub.Events() {
			if e.RunID != receipt.RunID {
				t.Fatal("cross-run event")
			}
			out = append(out, e.Seq)
		}
		return out
	}
	got := read(fast)
	m.Wait()
	r, err := db.Runs().Get(ctx, receipt.RunID)
	if err != nil || r.Status != storage.RunStatusCompleted || int64(len(got)) != r.LastSeq || len(got) <= 128 {
		t.Fatal("incomplete run", err, len(got), r.Status)
	}
	for i, seq := range got {
		if seq != int64(i+1) {
			t.Fatal("sequence gap")
		}
	}
	if !slices.Equal(got, read(stalled)) || !slices.Equal(got[25:], read(watch(25))) || fixture.CallCount() != 1 {
		t.Fatal("readers diverged or caused another call")
	}
}
