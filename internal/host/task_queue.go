package host

import (
	"context"
	"slices"
	"time"
)

// These strings are shared by the on-disk queue and WebView task summaries.
const (
	taskQueued       = "queued"
	taskProvisioning = "provisioning"
	taskRunning      = "running"
	taskReview       = "review"
	taskInterrupting = "interrupting"
	taskCanceling    = "canceling"
	taskInterrupted  = "interrupted"
	taskCanceled     = "canceled"
	taskDone         = "done"
	taskFailed       = "failed"

	maxOwnerTasks = 80
	maxQueueTasks = 256
)

type savedTask struct {
	Task
	Owner string
	projectRef
	Provider, Goal string
	WebSearch      bool              `json:"webSearch,omitempty"`
	Checkout       projectRef        `json:",omitzero"`
	Outputs        map[string]string `json:",omitempty"`
}

func (t savedTask) attached() bool {
	return t.Worktree != nil && t.Worktree.Attached
}

func (t savedTask) deletable() bool {
	return !t.pending() && !t.attached()
}

func (t savedTask) hasAnswer() bool {
	return t.Status == taskDone || t.Status == taskReview
}

func (t savedTask) pending() bool {
	return t.Status == taskQueued || t.inFlight()
}

func (t savedTask) inFlight() bool {
	return t.Status == taskProvisioning || t.Status == taskRunning || t.Status == taskCanceling || t.Status == taskInterrupting
}

func (t *savedTask) cancel() {
	if t.Status == taskQueued {
		t.mark(taskCanceled)
	} else {
		t.mark(taskCanceling)
	}
}

func (t *savedTask) recover() {
	if t.Status == taskCanceling {
		t.mark(taskCanceled)
	} else {
		t.mark(taskInterrupted)
	}
}

func (t *savedTask) mark(status string) {
	t.Status = status
	t.Updated = time.Now().UnixMilli()
	// A notification shares the task's lifetime and never duplicates its contents.
	if !t.pending() && t.Finished == 0 {
		t.Finished = t.Updated
		t.Unread = true
	}
}

type taskResult struct {
	answer string
	runErr error
	ctxErr error
}

// Explicit cancellation and pause take priority over a concurrent model reply.
func (t *savedTask) finish(paused bool, result taskResult) {
	switch {
	case t.Status == taskCanceling:
		t.mark(taskCanceled)
	case paused || t.Status == taskInterrupting || result.ctxErr == context.Canceled:
		t.mark(taskInterrupted)
	case result.ctxErr == context.DeadlineExceeded:
		t.fail("TIMEOUT")
	case result.runErr != nil:
		t.fail(taskErrorCode(result.runErr))
	case t.attached():
		t.mark(taskReview)
	default:
		t.mark(taskDone)
	}
}

func (t *savedTask) fail(code string) {
	t.mark(taskFailed)
	t.Error = code
}

// Never persist arbitrary messages from a provider or helper.
func taskErrorCode(err error) string {
	switch err {
	case errConfig, errLimit, errProject, errRuntime, errStore, errWorktreeGit, errWorktree, errWorktreeDirty, errWorktreeMissing, errWorktreeChanged:
		return err.Error()
	default:
		return errWorker.Error()
	}
}

type queue struct {
	Receipts  []savedReceipt `json:",omitempty"`
	Journal   taskJournal    `json:",omitzero"`
	Paused    bool
	PausedBy  string `json:",omitempty"`
	Items     []savedTask
	Routines  []savedRoutine  `json:",omitempty"`
	Templates []savedTemplate `json:",omitempty"`
	retired   []string
}

func (q *queue) index(owner, id string) int {
	return slices.IndexFunc(q.Items, func(t savedTask) bool { return t.ID == id && t.Owner == owner })
}

func (q *queue) list(owner string) TaskList {
	view := TaskList{Paused: q.Paused, Items: []Task{}, Routines: []Routine{}, Templates: []TaskTemplate{}}
	for _, r := range q.Routines {
		if r.Owner == owner {
			view.Routines = append(view.Routines, r.Routine)
		}
	}
	for _, v := range q.Templates {
		if v.Owner == owner {
			view.Templates = append(view.Templates, v.TaskTemplate)
		}
	}
	for n := len(q.Items) - 1; n >= 0; n-- {
		item := q.Items[n]
		if item.Owner == owner {
			view.Items = append(view.Items, item.Task)
		}
	}
	return view
}

func (q *queue) needsWorker() bool {
	return !q.Paused && (slices.ContainsFunc(q.Items, savedTask.pending) || slices.ContainsFunc(q.Routines, func(r savedRoutine) bool { return !r.Paused }))
}

func (q *queue) running(t savedTask) bool {
	i := q.index(t.Owner, t.ID)
	return !q.Paused && i >= 0 && (q.Items[i].Status == taskRunning || q.Items[i].Status == taskProvisioning)
}

func (q *queue) provisioning(t savedTask) *savedTask {
	i := q.index(t.Owner, t.ID)
	if q.Paused || i < 0 || t.Worktree == nil {
		return nil
	}
	item := &q.Items[i]
	if item.Status != taskProvisioning || item.projectRef != t.projectRef ||
		item.Checkout != t.Checkout || item.Worktree == nil || *item.Worktree != *t.Worktree {
		return nil
	}
	return item
}

func (q *queue) clearCompleted(owner string) []string {
	var removed []string
	kept := q.Items[:0]
	for _, item := range q.Items {
		if item.Owner == owner && item.deletable() {
			removed = append(removed, item.ID)
			continue
		}
		kept = append(kept, item)
	}
	q.Items = kept
	return removed
}

// A nil claim with zero wait means idle. Equal deadlines keep insertion order.
func (q *queue) claim(now int64, open activeWindows) (*savedTask, time.Duration) {
	if q.Paused {
		return nil, 0
	}
	next := q.earliest(open)
	if next == nil {
		return nil, 0
	}
	if delay := next.due() - now; delay > 0 {
		return nil, min(time.Duration(delay)*time.Millisecond, time.Second)
	}
	if next.Worktree != nil {
		next.mark(taskProvisioning)
	} else {
		next.mark(taskRunning)
	}
	claimed := *next // A long-running task must not retain the entire queue.
	return &claimed, 0
}

func (q *queue) earliest(open activeWindows) *savedTask {
	var next *savedTask
	for i := range q.Items {
		t := &q.Items[i]
		if t.Status == taskQueued && (t.RunAfterQuit || open[t.Owner]) && (next == nil || t.due() < next.due()) {
			next = t
		}
	}
	return next
}

func (q *queue) deadline(open activeWindows) int64 {
	var due int64
	if t := q.earliest(open); t != nil {
		due = t.due()
	}
	if r := q.nextRoutine(open); r != nil && (due == 0 || r.Next < due) {
		due = r.Next
	}
	return due
}

func (t savedTask) due() int64 {
	if t.RoutineID != "" {
		return t.Start
	}
	return max(t.Created, t.Start)
}

// Leave pending work, explicit cancellations and unattended grants intact.
func (q *queue) interruptWindowTasks(owner string) bool {
	changed := false
	for i := range q.Items {
		t := &q.Items[i]
		if t.Owner == owner && !t.RunAfterQuit && (t.Status == taskRunning || t.Status == taskProvisioning) {
			t.mark(taskInterrupting)
			changed = true
		}
	}
	return changed
}

func (q *queue) recoverInterrupted() bool {
	changed := false
	for n := range q.Items {
		if q.Items[n].inFlight() {
			q.Items[n].recover()
			changed = true
		}
	}
	return changed
}

func (q *queue) apply(owner string, r TaskRequest, next savedTask) (int, error) {
	i := q.index(owner, r.ID)
	if r.ID != "" && i < 0 {
		return -1, errTask
	}
	switch r.Action {
	case "list":
	case "read":
		if i < 0 || q.Items[i].pending() {
			return -1, errTask
		}
		q.Items[i].Unread = false
	case "read-all":
		for n := range q.Items {
			if q.Items[n].Owner == owner && q.Items[n].Finished <= r.ReadThrough {
				q.Items[n].Unread = false
			}
		}
	case "create", "retry":
		if r.Action == "retry" && (i < 0 || q.Items[i].pending()) {
			return -1, errTask
		}
		return q.enqueue(owner, next)
	case "cancel":
		if i < 0 || !q.Items[i].pending() {
			return -1, errTask
		}
		q.Items[i].cancel()
	case "delete":
		if i < 0 || q.Items[i].pending() {
			return -1, errTask
		}
		if q.Items[i].attached() {
			return -1, errWorktreeAttached
		}
		q.Items = slices.Delete(q.Items, i, i+1)
		return -1, nil
	case "pause":
		return i, q.pause(owner)
	case "start":
		if q.Paused && q.PausedBy != "" && q.PausedBy != owner && q.ownerPending(q.PausedBy) {
			return -1, errOtherOwner
		}
		q.Paused = false
		q.PausedBy = ""
	default:
		return -1, errInvalid
	}
	return i, nil
}

func (q *queue) enqueue(owner string, next savedTask) (int, error) {
	count, total := 0, 0
	for _, item := range q.Items {
		if item.RoutineID != "" {
			continue
		}
		total++
		if item.Owner == owner {
			count++
		}
	}
	if count >= maxOwnerTasks || total >= maxQueueTasks {
		return -1, errLimit
	}
	q.Items = append(q.Items, next)
	return len(q.Items) - 1, nil
}

func (q *queue) ownerPending(owner string) bool {
	return slices.ContainsFunc(q.Routines, func(r savedRoutine) bool { return r.Owner == owner && !r.Paused }) ||
		slices.ContainsFunc(q.Items, func(t savedTask) bool { return t.Owner == owner && t.pending() })
}

func (q *queue) pause(owner string) error {
	for _, r := range q.Routines {
		if r.Owner != owner && !r.Paused {
			return errOtherOwner
		}
	}
	for _, t := range q.Items {
		if t.Owner != owner && t.pending() {
			return errOtherOwner
		}
	}
	for n := range q.Items {
		if q.Items[n].Status == taskRunning || q.Items[n].Status == taskProvisioning {
			q.Items[n].mark(taskInterrupting)
		}
	}
	q.Paused = true
	q.PausedBy = owner
	return nil
}
