package host

import (
	"os"
	"testing"
)

func TestTaskStorePublishesOnlySuccessfulResults(t *testing.T) {
	d := taskStore(t.TempDir())
	holdTaskWindow(t, d, "guest")
	task := savedTask{Task: Task{ID: randomID(), Status: "running"}, Owner: "guest"}
	if err := d.edit(func(q *queue) (bool, error) {
		q.Items = []savedTask{task}
		q.Items[0].cancel()
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	result := taskResult{answer: "late reply"}
	if err := d.finish(task, result); err != nil {
		t.Fatal(err)
	}
	path := d.path(task.ID + ".txt")
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("stored a canceled reply")
	}
	if err := d.edit(func(q *queue) (bool, error) {
		if q.Items[0].Status != "canceled" {
			t.Fatal("ignored cancellation while model was running")
		}
		q.Items[0] = task
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := d.finish(task, result); err != nil {
		t.Fatal(err)
	}
	q, err := d.snapshot()
	if err != nil || len(q.Items) != 1 || q.Items[0].Status != "failed" || q.Items[0].Error != errStore.Error() {
		t.Fatal("reported success after answer publication failed")
	}
}

func TestTaskStoreRejectsInvalidQueue(t *testing.T) {
	d := taskStore(t.TempDir())
	for _, raw := range []string{`{`, `{"Items":[{"id":"../unsafe"}]}`, `{"Items":[{}]}`} {
		if err := atomicFile(d.path("queue.json"), []byte(raw)); err != nil {
			t.Fatal(err)
		}
		if _, err := d.snapshot(); err != errStore {
			t.Fatal("accepted malformed task store")
		}
	}
}

func TestTaskStoreTransactionAndServiceLock(t *testing.T) {
	r := reviewHost(t).runtime
	d, err := r.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	unlock, err := d.lockService()
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	if err := d.edit(func(q *queue) (bool, error) {
		q.Paused = true
		q.Items = []savedTask{{Task: Task{ID: randomID(), Status: "running"}}}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := r.RunService(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := d.edit(func(q *queue) (bool, error) {
		if changed, err := d.recoverPaused(q); err != nil || changed {
			t.Fatal("recovered a task owned by a live worker")
		}
		q.Items = nil
		return true, errTask
	}); err != errTask {
		t.Fatal("failed transaction did not return its error")
	}
	q, err := d.snapshot()
	if err != nil || !q.Paused || len(q.Items) != 1 || q.Items[0].Status != "running" {
		t.Fatal("second worker or failed transaction changed the queue")
	}
}
