package host

import (
	"context"
	"testing"
	"time"
)

func TestWorkerDoesNotStartUnattendedTasksByDefault(t *testing.T) {
	store := taskStore(t.TempDir())
	plan := sampleRoutine(time.Now().Add(-time.Minute).UnixMilli())
	if err := store.edit(func(q *queue) (bool, error) {
		q.Items = []savedTask{{Owner: "guest", Task: Task{ID: randomID(), Status: taskQueued}}}
		q.Routines = []savedRoutine{plan}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	w := taskWorker{store: store}
	released := false
	task, wait, err := w.claim(true, func() { released = true })
	if err != nil || task != nil || wait != 0 || !released {
		t.Fatalf("worker accepted a task or scheduled another wake without an open desktop: %v", err)
	}
	q, err := store.snapshot()
	if err != nil || q.Items[0].Status != taskQueued || q.Routines[0].Next != plan.Next {
		t.Fatal("unattended worker changed a deferred slot")
	}
}

func TestLastDesktopCloseInterruptsAnActiveTask(t *testing.T) {
	h := reviewHost(t)
	if _, err := h.Open(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Account(t.Context(), h.space.version, "local", "en"); err != nil {
		t.Fatal(err)
	}
	other := New(h.runtime, Dialogs{})
	t.Cleanup(other.Close)
	if _, err := other.Open(t.Context()); err != nil {
		t.Fatal(err)
	}
	store, err := h.runtime.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	item := savedTask{Owner: h.auth.owner(), Task: Task{ID: randomID(), Status: taskQueued}}
	if err := store.edit(func(q *queue) (bool, error) { q.Items = []savedTask{item}; return true, nil }); err != nil {
		t.Fatal(err)
	}
	calls := 0
	w := taskWorker{store: store, execute: func(ctx context.Context, _ savedTask) (string, error) {
		calls++
		h.Close()
		q, err := store.snapshot()
		if err != nil || !q.running(item) {
			t.Fatal("closing one of two windows interrupted shared work")
		}
		other.Close()
		select {
		case <-ctx.Done():
		case <-time.After(3 * time.Second):
			t.Fatal("closing the last window did not cancel active work")
		}
		return "late answer", nil
	}}
	if err := w.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	q, err := store.snapshot()
	if err != nil || calls != 1 || q.Paused || q.Items[0].Status != taskInterrupted {
		t.Fatal("work replayed, completed late or paused the entire queue")
	}
}

func holdTaskWindow(t *testing.T, d taskStore, owner string) {
	t.Helper()
	release, err := lockProfileFile(d.windowPath(owner), lockOptions{shared: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(release)
}

func TestSuspendedOwnerDoesNotBlockEligibleTasksAndRoutines(t *testing.T) {
	d := taskStore(t.TempDir())
	holdTaskWindow(t, d, "present")
	now := time.Now().UnixMilli()
	oldest := sampleRoutine(now - 6000)
	oldest.Owner = "away"
	approved := sampleRoutine(now - 3000)
	approved.Owner = "away"
	approved.RunAfterQuit = true
	queued := func(owner string, due int64, allowed bool) savedTask {
		return savedTask{Owner: owner, Task: Task{ID: randomID(), Created: due, Status: taskQueued, RunAfterQuit: allowed}}
	}
	suspended := queued("away", now-5000, false)
	interactive := queued("present", now-4000, false)
	unattended := queued("away", now-2000, true)
	if err := d.edit(func(q *queue) (bool, error) {
		q.Routines = []savedRoutine{oldest, approved}
		q.Items = []savedTask{suspended, interactive, unattended}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}

	w := taskWorker{store: d}
	for i, want := range []string{interactive.ID, approved.ID, unattended.ID} {
		item, _, err := w.claim(i == 0, func() { t.Fatal("eligible job was skipped") })
		if err != nil || item == nil {
			t.Fatalf("claim %d: %v", i, err)
		}
		if i == 1 {
			if item.RoutineID != want || !item.RunAfterQuit || item.Owner != approved.Owner {
				t.Fatal("routine execution lost its owner or its approved permission")
			}
		} else if item.ID != want {
			t.Fatal("claim order ignored eligibility")
		}
		if !d.mayContinue(*item) {
			t.Fatal("eligible task lost permission")
		}
		if err := d.finish(*item, taskResult{answer: "finished"}); err != nil {
			t.Fatal(err)
		}
	}
	q, err := d.snapshot()
	if err != nil || len(q.Items) != 4 || q.Items[0].Status != taskQueued || q.Routines[0].Next != oldest.Next || q.Routines[1].Next <= now {
		t.Fatal("wrong routine deadline advanced or suspended job consumed")
	}
	for _, item := range q.Items[1:] {
		if item.Status != taskDone {
			t.Fatal("wrong owner blocked an authorized result")
		}
	}
}

func TestTaskWindowTransitionIsSerializedWithClaims(t *testing.T) {
	h := reviewHost(t)
	h.connectTaskWindow()
	if h.taskWindow == nil {
		t.Fatal("no window lock")
	}
	d := h.taskWindow.store
	release := h.taskWindow.release
	h.taskWindow.release = func() {
		if unlock, err := fileLock(d.path("queue.lock"), false); err != errBusy {
			if err == nil {
				unlock()
			}
			t.Error("a new window could revive an old job during sign-out")
		}
		release()
	}
	item := savedTask{Owner: "guest", Task: Task{ID: randomID(), Status: taskRunning}}
	if err := d.edit(func(q *queue) (bool, error) {
		q.Items = []savedTask{item}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	switchAccount := func(v viewer, status string) {
		epoch := h.auth.info.Epoch
		h.auth.installViewer(v, status, "", "")
		h.activateAccount(epoch, false)
	}
	switchAccount(viewer{owner: "other"}, "signedIn")
	if h.taskWindow == nil || h.taskWindow.owner != "other" || d.mayContinue(item) {
		t.Fatal("account transition did not revoke the previous window")
	}
	switchAccount(viewer{}, "offline")
	if h.taskWindow != nil {
		t.Fatal("unverified session acquired a window")
	}
	switchAccount(viewer{owner: legacyLocalOwner}, accountLocal)
	if h.taskWindow == nil || d.mayContinue(item) {
		t.Fatal("reopening restored interrupted work")
	}
	if err := d.finish(item, taskResult{answer: "late answer"}); err != nil {
		t.Fatal(err)
	}
	q, err := d.snapshot()
	if err != nil || q.Items[0].Status != taskInterrupted {
		t.Fatal("late reply was accepted")
	}
	if _, err := d.answer(item.ID); err == nil {
		t.Fatal("late reply was persisted")
	}
}

func TestReopenAfterAbruptWindowLossCannotReviveBoundRun(t *testing.T) {
	for _, allowed := range []bool{false, true} {
		h := reviewHost(t)
		d, err := h.runtime.taskStore()
		if err != nil {
			t.Fatal(err)
		}
		release, err := lockProfileFile(d.windowPath("guest"), lockOptions{shared: true})
		if err != nil {
			t.Fatal(err)
		}
		task := savedTask{Owner: "guest", Task: Task{ID: randomID(), Status: taskRunning, RunAfterQuit: allowed}}
		if err := d.edit(func(q *queue) (bool, error) {
			q.Items = []savedTask{task}
			return true, nil
		}); err != nil {
			release()
			t.Fatal(err)
		}
		// Losing the OS lock is the only notification after a crash. Simulate
		// another desktop opening before the worker gets a chance to poll.
		release()
		h.connectTaskWindow()
		if h.taskWindow == nil || d.mayContinue(task) != allowed {
			t.Fatalf("a quick restart changed execution eligibility (approved=%v)", allowed)
		}
		if err := d.finish(task, taskResult{answer: "late reply"}); err != nil {
			t.Fatal(err)
		}
		if _, err := d.answer(task.ID); (err == nil) != allowed {
			t.Fatalf("wrong publication after a crash (approved=%v)", allowed)
		}
	}
}
