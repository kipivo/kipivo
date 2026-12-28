package host

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestCrashTaskWorkerRecoversInterruptedWithoutReplay(t *testing.T) {
	store := taskStore(t.TempDir())
	interrupted := savedTask{
		Task:  Task{ID: randomID(), Status: taskRunning, Title: "In-flight"},
		Owner: "guest",
		Goal:  "already billed",
	}
	queued := savedTask{
		Task:  Task{ID: randomID(), Status: taskQueued, Title: "Queued"},
		Owner: "guest",
		Goal:  "next task",
	}
	if err := store.edit(func(q *queue) (bool, error) {
		q.Items = []savedTask{interrupted, queued}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}

	var executed []string
	worker := taskWorker{
		store: store,
		execute: func(_ context.Context, claimed savedTask) (string, error) {
			executed = append(executed, claimed.ID)
			return "done:" + claimed.Goal, nil
		},
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := worker.run(ctx); err != nil {
		t.Fatal(err)
	}
	recovered, err := store.snapshot()
	if err != nil || len(executed) != 0 || len(recovered.Items) != 2 || recovered.Items[0].Status != taskInterrupted || recovered.Items[1].Status != taskQueued {
		t.Fatal("recovery must mark interrupted work and defer the queue until the owner returns")
	}
	holdTaskWindow(t, store, "guest")
	if err := worker.run(ctx); err != nil {
		t.Fatal(err)
	}
	if len(executed) != 1 || executed[0] != queued.ID {
		t.Fatalf("expected only queued task %s to run, got %v", queued.ID, executed)
	}
	q, err := store.snapshot()
	if err != nil || len(q.Items) != 2 {
		t.Fatalf("unexpected snapshot: err=%v items=%d", err, len(q.Items))
	}
	if q.Items[0].Status != taskInterrupted {
		t.Fatalf("interrupted task not marked %q: %+v", taskInterrupted, q.Items[0])
	}
	if q.Items[1].Status != taskDone {
		t.Fatalf("queued task did not finish with %q: %+v", taskDone, q.Items[1])
	}
}

func TestCrashHistoryStoreTruncatedTailRejectsCorruption(t *testing.T) {
	dir := t.TempDir()
	base := historyStore{path: filepath.Join(dir, "base.json")}
	sample := &library{
		Projects: []savedProject{{
			projectRef: projectRef{Key: "proj-1", Root: "/tmp/project"},
			Chats: []savedChat{{
				Chat: Chat{
					ID:     1,
					Title:  "Crash Test",
					Source: "source-1",
				},
				Messages: []Exchange{{
					Question: "hello",
					Answer:   "world",
				}},
			}},
		}},
	}
	if _, err := base.update(fingerprint(nil), sample); err != nil {
		t.Fatal(err)
	}
	full, err := os.ReadFile(base.path)
	if err != nil {
		t.Fatal(err)
	}

	// Test key prefix cuts plus every byte across the final 24 bytes.
	cuts := []int{1, len(full) / 2}
	tailStart := len(full) - 24
	if tailStart < 1 {
		tailStart = 1
	}
	for cut := tailStart; cut < len(full); cut++ {
		cuts = append(cuts, cut)
	}
	for _, cut := range cuts {
		damaged := historyStore{path: filepath.Join(dir, fmt.Sprintf("cut-%d.json", cut))}
		if err := atomicFile(damaged.path, full[:cut]); err != nil {
			t.Fatal(err)
		}
		if _, err := damaged.load(); !errors.Is(err, errStore) {
			t.Fatalf("cut %d: expected errStore, got %v", cut, err)
		}
		if _, err := damaged.update(fingerprint(nil), sample); !errors.Is(err, errHistoryChanged) {
			t.Fatalf("cut %d: stale update should fail with errHistoryChanged, got %v", cut, err)
		}
	}
}

func TestCrashHistoryStoreConcurrentWritersPreserveValidJSON(t *testing.T) {
	store := historyStore{path: filepath.Join(t.TempDir(), "concurrent.json")}
	if _, err := store.update(fingerprint(nil), &library{}); err != nil {
		t.Fatal(err)
	}

	const workers = 6
	const updatesPerWorker = 4
	var succeeded atomic.Int32
	var conflicts atomic.Int32
	var wg sync.WaitGroup

	for workerID := range workers {
		wg.Go(func() {
			deadline := time.Now().Add(5 * time.Second)
			for step := range updatesPerWorker {
				for time.Now().Before(deadline) {
					current, err := store.load()
					if err != nil {
						t.Errorf("worker %d load failed: %v", workerID, err)
						return
					}
					next := current.library
					next.Projects = append(append([]savedProject(nil), next.Projects...), savedProject{
						projectRef: projectRef{
							Key:  fmt.Sprintf("p-%d-%d", workerID, step),
							Root: fmt.Sprintf("/tmp/p-%d-%d", workerID, step),
						},
					})
					_, err = store.update(current.version, &next)
					if err == nil {
						succeeded.Add(1)
						break
					}
					if errors.Is(err, errHistoryChanged) || errors.Is(err, errBusy) {
						conflicts.Add(1)
						time.Sleep(time.Duration(workerID+1) * time.Millisecond)
						continue
					}
					t.Errorf("worker %d unexpected error: %v", workerID, err)
					return
				}
			}
		})
	}
	wg.Wait()

	if succeeded.Load() != workers*updatesPerWorker {
		t.Fatalf("expected %d updates, got %d (conflicts=%d)", workers*updatesPerWorker, succeeded.Load(), conflicts.Load())
	}
	raw, err := os.ReadFile(store.path)
	if err != nil {
		t.Fatal(err)
	}
	var parsed library
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("corrupted json after concurrent writes: %v", err)
	}
	if len(parsed.Projects) != workers*updatesPerWorker {
		t.Fatalf("expected %d projects, got %d", workers*updatesPerWorker, len(parsed.Projects))
	}
}
