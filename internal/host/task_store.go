package host

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
)

const maxQueueBytes = 16 << 20

var taskID = regexp.MustCompile(`^[0-9a-f]{32}$`)

type taskStore string

func (r Runtime) taskStore() (taskStore, error) {
	path, err := r.privateDir("tasks")
	return taskStore(path), err
}

func (d taskStore) path(name string) string { return filepath.Join(string(d), name) }

func (d taskStore) lockService() (func(), error) {
	return fileLock(d.path("service.lock"), false)
}

func (d taskStore) active() (bool, error) {
	unlock, err := d.lockService()
	if err == errBusy {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	unlock()
	return false, nil
}

// Queue updates are serialized between desktop instances and the detached worker.
// Never run a model, ask for consent or wait for the service lock in this transaction.
func (d taskStore) edit(f func(*queue) (bool, error)) error {
	return d.transaction(f, nil)
}

func (d taskStore) transaction(f func(*queue) (bool, error), committed func(*queue)) error {
	q, unlock, err := d.lockQueue()
	if err != nil {
		return err
	}
	defer unlock()
	before := q.projection()
	dirty, err := f(&q)
	if err != nil {
		return err
	}
	if !dirty {
		if committed != nil {
			committed(&q)
		}
		return nil
	}
	q.journalChanges(before)
	data, err := json.Marshal(q)
	if err != nil || len(data) > maxQueueBytes {
		return errLimit
	}
	if err := atomicFile(d.path("queue.json"), data); err != nil {
		return err
	}
	if committed != nil {
		committed(&q)
	}
	for _, id := range q.retired {
		if err := d.deleteAnswer(id); err != nil {
			return err
		}
	}
	return nil
}

func (d taskStore) loadQueue() (queue, error) {
	raw, err := loadPrivate(d.path("queue.json"), maxQueueBytes)
	var q queue
	if err != nil || (raw != nil && json.Unmarshal(raw, &q) != nil) {
		return queue{}, errStore
	}
	for _, item := range q.Items {
		if !taskID.MatchString(item.ID) || !item.validWorktree() ||
			(item.RoutineID != "" && (!taskID.MatchString(item.RoutineID) || item.Worktree != nil)) {
			return queue{}, errStore
		}
	}
	if !q.validLibrary() || len(q.Journal.Entries) > journalSize || len(q.Receipts) > maxReceipts {
		return queue{}, errStore
	}
	return q, nil
}

// Window registration, eligibility checks and mutations must all observe
// the same queue revision. The caller owns the lock only on success.
func (d taskStore) lockQueue() (queue, func(), error) {
	unlock, err := fileLock(d.path("queue.lock"), true)
	if err != nil {
		return queue{}, nil, err
	}
	q, err := d.loadQueue()
	if err != nil {
		unlock()
		return queue{}, nil, err
	}
	return q, unlock, nil
}

func (d taskStore) snapshot() (queue, error) {
	q, unlock, err := d.lockQueue()
	if err == nil {
		unlock()
	}
	return q, err
}

// If a paused service exited mid-turn, do not strand its old slot.
func (d taskStore) recoverPaused(q *queue) (bool, error) {
	if !q.Paused {
		return false, nil
	}
	alive, err := d.active()
	if err != nil || alive {
		return false, err
	}
	return q.recoverInterrupted(), nil
}

// Re-read the current item under the queue lock before publishing an answer.
func (d taskStore) finish(t savedTask, result taskResult) error {
	return d.edit(func(q *queue) (bool, error) {
		i := q.index(t.Owner, t.ID)
		if i < 0 {
			return false, errStore
		}
		saved := &q.Items[i]
		saved.finish(q.Paused || (!saved.RunAfterQuit && !d.windowOpen(saved.Owner)), result)
		if saved.hasAnswer() && d.saveAnswer(t.ID, result.answer) != nil {
			saved.fail(errStore.Error())
		}
		q.completeRun(*saved, saved.Updated)
		return true, nil
	})
}

// Answers are separate so polling never parses unrelated model output.
func (d taskStore) answer(id string) (string, error) {
	raw, err := loadPrivate(d.path(id+".txt"), 2<<20)
	if err != nil || raw == nil {
		return "", errStore
	}
	return string(raw), nil
}

func (d taskStore) saveAnswer(id, text string) error {
	return atomicFile(d.path(id+".txt"), []byte(text))
}

func (d taskStore) deleteAnswer(id string) error {
	if err := os.Remove(d.path(id + ".txt")); err != nil && !os.IsNotExist(err) {
		return errStore
	}
	return nil
}
