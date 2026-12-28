package host

import (
	"context"
	"reflect"
	"testing"
	"time"
)

func TestWorkerReleasesIdleServiceUnderQueueLock(t *testing.T) {
	w := taskWorker{store: taskStore(t.TempDir())}
	released := false
	next, wait, err := w.claim(true, func() {
		unlock, err := fileLock(w.store.path("queue.lock"), false)
		if err == nil {
			unlock()
		}
		if err != errBusy {
			t.Fatal("enqueue could race with idle shutdown")
		}
		released = true
	})
	if err != nil || next != nil || wait != 0 || !released {
		t.Fatal("idle worker did not release the service")
	}
}

func TestWorkerClaimsBeforeExecutionAndObservesCancel(t *testing.T) {
	store := taskStore(t.TempDir())
	holdTaskWindow(t, store, "guest")
	task := savedTask{Task: Task{ID: randomID(), Status: "queued"}, Owner: "guest"}
	if err := store.edit(func(q *queue) (bool, error) {
		q.Items = []savedTask{task}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	calls := 0
	w := taskWorker{store: store, execute: func(ctx context.Context, claimed savedTask) (string, error) {
		calls++
		if active, err := store.active(); err != nil || !active {
			t.Fatal("lost service lock while executing")
		}
		if err := store.edit(func(q *queue) (bool, error) {
			if !q.running(task) || !reflect.DeepEqual(claimed, q.Items[0]) {
				t.Fatal("worker executed an uncommitted claim")
			}
			_, err := q.apply(task.Owner, TaskRequest{Action: "cancel", ID: task.ID}, savedTask{})
			return true, err
		}); err != nil {
			t.Fatal(err)
		}
		<-ctx.Done()
		if ctx.Err() != context.Canceled {
			t.Fatal("worker did not observe queue cancellation")
		}
		return "late answer", nil
	}}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	if err := w.run(ctx); err != nil || calls != 1 {
		t.Fatal("expected a single execution")
	}
	q, err := store.snapshot()
	if err != nil || len(q.Items) != 1 || q.Items[0].Status != "canceled" {
		t.Fatal("late answer won over cancellation")
	}
	if active, err := store.active(); err != nil || active {
		t.Fatal("service lock was not released")
	}
}
