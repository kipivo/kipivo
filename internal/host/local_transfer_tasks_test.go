package host

import (
	"reflect"
	"slices"
	"strings"
	"testing"
)

func transferTask(owner, routine, status string) savedTask {
	return savedTask{
		Task:  Task{ID: randomID(), RoutineID: routine, Status: status, RunAfterQuit: true},
		Owner: owner, Goal: "fixture",
	}
}

func transferRoutine(owner string, ref projectRef) savedRoutine {
	return savedRoutine{
		Routine: Routine{ID: randomID(), Version: randomID(), Provider: "provider", RunAfterQuit: true,
			Paused: true, Schedule: Schedule{Kind: "daily", Zone: "UTC", Minute: 1}},
		Owner: owner, projectRef: ref, Goal: "fixture",
	}
}

func transferTemplate(owner string) savedTemplate {
	return savedTemplate{TaskTemplate: TaskTemplate{ID: randomID(), Version: randomID(), Title: "fixture"}, Goal: "template", Owner: owner}
}

func TestLocalTransferTasksMoveWholeFamiliesAndKeepReceipts(t *testing.T) {
	h := reviewHost(t)
	from, to := localIdentity{ID: randomID()}.owner(), fingerprint([]byte("account"))
	store, err := h.runtime.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	ref := h.space.folder.reference()
	past := transferRoutine(from, ref)
	busy := transferRoutine(from, ref)
	active := transferRoutine(from, ref)
	active.Paused, active.Next = false, 100
	completed := transferTask(from, "", taskDone)
	completed.projectRef = ref
	completed.Unread, completed.Finished = true, 42
	attached := transferTask(from, "", taskFailed)
	attached.projectRef = ref
	attached.Worktree = &TaskWorktree{Branch: worktreeBranch(attached.ID), Base: strings.Repeat("a", 40), Attached: true}
	attached.Checkout = projectRef{Root: worktreePath(ref.Root, attached.ID), Key: "checkout"}
	move := []savedTask{completed, transferTask(from, past.ID, taskDone), transferTask(from, randomID(), taskCanceled)}
	keep := []savedTask{
		attached, transferTask(from, "", taskRunning), transferTask(from, "", taskReview),
		transferTask(from, busy.ID, taskDone), transferTask(from, busy.ID, taskQueued),
		transferTask(from, active.ID, taskDone), transferTask(to, "", taskDone),
		transferTask(fingerprint([]byte("other")), "", taskDone),
	}
	template := transferTemplate(from)
	receipt := savedReceipt{Receipt: Receipt{RequestID: randomID(), Action: "create", State: "completed", ResourceID: completed.ID, TaskStatus: taskDone}, Owner: from, Digest: randomID()}
	if err := store.edit(func(q *queue) (bool, error) {
		q.Items = slices.Concat(move, keep)
		q.Routines = []savedRoutine{past, busy, active}
		q.Templates = []savedTemplate{template}
		q.Receipts = []savedReceipt{receipt}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.saveAnswer(completed.ID, "result"); err != nil {
		t.Fatal(err)
	}
	before, err := store.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	localCursor, _, _ := before.Journal.after(from, ref.Key, "")
	accountCursor, _, _ := before.Journal.after(to, ref.Key, "")
	if chats, tasks := h.localImportOptions(from, to); chats || !tasks {
		t.Fatal("missing eligible local tasks")
	}
	if err := h.moveLocalTasks(from, to); err != nil {
		t.Fatal(err)
	}
	q, err := store.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range move {
		index := q.index(to, item.ID)
		if index < 0 || q.index(from, item.ID) >= 0 || q.Items[index].RunAfterQuit || q.Items[index].Status != item.Status {
			t.Fatal("finished task not moved safely")
		}
	}
	if !reflect.DeepEqual(q.Items[len(move):], keep) || !reflect.DeepEqual(q.Routines[1:], before.Routines[1:]) {
		t.Fatal("moved pending, attached, enabled or unrelated records")
	}
	if plan := q.Routines[0]; plan.Owner != to || !plan.Paused || plan.RunAfterQuit || plan.Version == past.Version || plan.ID != past.ID {
		t.Fatal("moved routine retained approval or stale version")
	}
	if moved := q.Templates[0]; moved.Owner != to || moved.Goal != template.Goal || moved.ID != template.ID || moved.Version == template.Version {
		t.Fatal("template identity or version was not refreshed correctly")
	}
	local := q.delta(taskService{owner: from, folder: h.space.folder}, localCursor)
	account := q.delta(taskService{owner: to, folder: h.space.folder}, accountCursor)
	if local.Reset || account.Reset || !slices.Contains(local.Events, TaskEvent{Kind: "task-removed", ID: completed.ID}) ||
		!slices.Contains(account.Events, TaskEvent{Kind: "task", ID: completed.ID, Status: taskDone}) ||
		!slices.Contains(local.Events, TaskEvent{Kind: "routine-removed", ID: past.ID}) ||
		!slices.Contains(account.Events, TaskEvent{Kind: "template", ID: template.ID}) ||
		!slices.Contains(account.WorkspaceIDs, completed.ID) || account.Unread != 1 || local.Unread != 0 {
		t.Fatal("owner subscriptions missed the transfer")
	}
	if answer, err := store.answer(completed.ID); err != nil || answer != "result" {
		t.Fatal("lost task result", err)
	}
	if q.receipt(to, receipt.RequestID) != nil {
		t.Fatal("local receipt crossed account boundary")
	}
	ticket, replay, err := store.reserve(from, receipt.RequestID, receipt.Action, receipt.Digest)
	if err != nil {
		t.Fatal(err)
	}
	defer ticket.release()
	if replay == nil || replay.State != "completed" || replay.ResourceID != "" || replay.TaskStatus != "" {
		t.Fatal("retry could charge twice or expose a moved resource")
	}
	if _, tasks := h.localImportOptions(from, to); tasks {
		t.Fatal("offered to move ineligible tasks")
	}
	if err := h.moveLocalTasks(from, to); err != errGone {
		t.Fatal("repeated move reported success", err)
	}
	if again, err := store.snapshot(); err != nil || !reflect.DeepEqual(q, again) {
		t.Fatal("retry changed the queue", err)
	}
	if live, err := store.active(); err != nil || live {
		t.Fatal("transfer started a worker", err)
	}
}

func TestLocalTransferTaskCapacityIsAtomic(t *testing.T) {
	for _, kind := range []string{"tasks", "runs", "family", "routines", "templates", "duplicate"} {
		t.Run(kind, func(t *testing.T) {
			h := reviewHost(t)
			from, to := legacyLocalOwner, fingerprint([]byte("account"))
			ref := h.space.folder.reference()
			store, err := h.runtime.taskStore()
			if err != nil {
				t.Fatal(err)
			}
			completed := transferTask(from, "", taskDone)
			want := errLimit
			if err := store.edit(func(q *queue) (bool, error) {
				q.Items = []savedTask{completed, transferTask(from, randomID(), taskInterrupted)}
				q.Routines = []savedRoutine{transferRoutine(from, ref)}
				q.Templates = []savedTemplate{transferTemplate(from)}
				switch kind {
				case "tasks":
					for range maxOwnerTasks {
						q.Items = append(q.Items, transferTask(to, "", taskDone))
					}
				case "runs":
					for range maxOwnerRuns {
						q.Items = append(q.Items, transferTask(to, randomID(), taskDone))
					}
				case "family":
					for range maxRunsPerRoutine {
						q.Items = append(q.Items, transferTask(from, q.Items[1].RoutineID, taskDone))
					}
				case "routines":
					for range maxRoutines {
						q.Routines = append(q.Routines, transferRoutine(to, ref))
					}
				case "templates":
					for range maxTemplates {
						q.Templates = append(q.Templates, transferTemplate(to))
					}
				case "duplicate":
					q.Templates[0].ID = completed.ID
					want = errStore
				}
				return true, nil
			}); err != nil {
				t.Fatal(err)
			}
			before, err := store.snapshot()
			if err != nil {
				t.Fatal(err)
			}
			if err := h.moveLocalTasks(from, to); err != want {
				t.Fatalf("unexpected result %v, want %v", err, want)
			}
			if after, err := store.snapshot(); err != nil || !reflect.DeepEqual(before, after) {
				t.Fatal("failed transfer changed the queue or journal", err)
			}
		})
	}
}
