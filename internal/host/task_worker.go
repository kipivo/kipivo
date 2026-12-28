package host

import (
	"context"
	"sync"
	"time"
)

// The worker owns a single service lock. Queue transactions end before execution.
type taskWorker struct {
	store      taskStore
	execute    func(context.Context, savedTask) (string, error)
	persistent bool
}

func (w taskWorker) run(ctx context.Context) error {
	unlock, err := w.store.lockService()
	if err == errBusy && !w.persistent {
		return nil
	}
	if err != nil {
		return err
	}
	release := sync.OnceFunc(func() { unlock(); w.store.signal() })
	defer release()
	w.store.signal()
	signal := w.store.subscribe()
	defer signal.close()
	for initial := true; ctx.Err() == nil; initial = false {
		next, wait, err := w.claim(initial, release)
		switch {
		case err != nil:
			return err
		case next != nil:
			if err := w.runTask(ctx, *next); err != nil {
				return err
			}
		case wait > 0:
			signal.wait(ctx, wait)
		default:
			return nil
		}
	}
	return nil
}

func (w *taskWorker) claim(initial bool, release func()) (*savedTask, time.Duration, error) {
	var next *savedTask
	var wait time.Duration
	err := w.store.edit(func(q *queue) (bool, error) {
		// Never replay a request that may already have been billed.
		recovered := initial && q.recoverInterrupted()
		now := time.Now().UnixMilli()
		open := w.store.activeWindows(q)
		changed := q.dispatchRoutine(now, open)
		next, wait = q.claim(now, open)
		if next == nil && !q.Paused {
			deadline := q.deadline(open)
			if deadline != 0 {
				wait = time.Duration(min(max(deadline-now, 1), 60_000)) * time.Millisecond
			}
		}
		if next == nil && wait == 0 {
			if w.persistent {
				wait = time.Minute
				return recovered || changed, nil
			}
			// Release under the queue lock so a concurrent enqueue cannot miss the exit.
			release()
		}
		return recovered || changed || next != nil, nil
	})
	return next, wait, err
}

func (w taskWorker) runTask(parent context.Context, t savedTask) error {
	ctx, cancel := context.WithTimeout(parent, 10*time.Minute)
	defer cancel()
	if !w.store.mayContinue(t) {
		return w.store.finish(t, taskResult{ctxErr: context.Canceled})
	}
	var watcher sync.WaitGroup
	watcher.Go(func() { w.watch(ctx, cancel, t) })
	answer, err := w.execute(ctx, t)
	// Take the outcome before stopping our own watcher.
	result := taskResult{answer: answer, runErr: err, ctxErr: ctx.Err()}
	cancel()
	watcher.Wait()
	return w.store.finish(t, result)
}

func (w taskWorker) watch(ctx context.Context, cancel context.CancelFunc, t savedTask) {
	signal := w.store.subscribe()
	defer signal.close()
	for ctx.Err() == nil {
		if !w.store.mayContinue(t) {
			cancel()
			return
		}
		signal.wait(ctx, 5*time.Second)
	}
}
