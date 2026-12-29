package host

import (
	"context"
	"path/filepath"
	"time"

	"github.com/fsnotify/fsnotify"
)

// Watch the directory, not the queue inode. Each commit replaces that inode.
// Subscribe before reading a snapshot so a concurrent commit cannot be lost.
type queueSignal struct {
	watch *fsnotify.Watcher
}

func (d taskStore) subscribe() *queueSignal {
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		return &queueSignal{}
	}
	if watcher.Add(string(d)) != nil {
		_ = watcher.Close()
		return &queueSignal{}
	}
	return &queueSignal{watcher}
}
func (s *queueSignal) close() {
	if s.watch != nil {
		_ = s.watch.Close()
		s.watch = nil
	}
}

// Return on a commit, a service transition, cancellation, or a bounded
// resync. Back off to timed reads only when notifications are unavailable.
func (s *queueSignal) wait(ctx context.Context, delay time.Duration) bool {
	var events <-chan fsnotify.Event
	var failures <-chan error
	if s.watch != nil {
		events, failures = s.watch.Events, s.watch.Errors
	} else {
		delay = min(delay, 2*time.Second)
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return false
		case <-timer.C:
			return false
		case <-failures:
			s.close()
			return true
		case event, ok := <-events:
			if !ok {
				s.close()
				return true
			}
			switch filepath.Base(event.Name) {
			case "queue.json", "activity":
				return true
			}
		}
	}
}

func (d taskStore) signal() {
	// Advisory only. The service lock remains the source of truth.
	_ = atomicFile(d.path("activity"), []byte(randomID()))
}

// FollowTasks returns the first snapshot or a bounded delta since cursor.
// The mutex is never held across a socket, file watch or disk read.
func (h *Host) FollowTasks(ctx context.Context, rev int, cursor string) (TaskDelta, error) {
	if cursor != "" && !taskID.MatchString(cursor) {
		return TaskDelta{}, errInvalid
	}
	s, err := h.taskService(rev)
	if err != nil {
		return TaskDelta{}, err
	}
	var signal *queueSignal
	if cursor != "" {
		signal = s.store.subscribe()
		defer signal.close()
	}
	q, err := s.store.snapshot()
	if err != nil {
		return TaskDelta{}, err
	}
	update := q.delta(s, cursor)
	if signal != nil && update.Cursor == cursor {
		signal.wait(ctx, 25*time.Second)
		if ctx.Err() != nil {
			return TaskDelta{}, ctx.Err()
		}
		q, err = s.store.snapshot()
		if err != nil {
			return TaskDelta{}, err
		}
		update = q.delta(s, cursor)
	}
	if h.deliverCompletedChatTasks(rev, s, &q) {
		return TaskDelta{}, errGone
	}
	update.Running, err = s.store.active()
	if err != nil {
		return TaskDelta{}, err
	}
	probe, cancel := context.WithTimeout(ctx, time.Second)
	core, _ := s.runtime.CoreStatus(probe)
	cancel()
	update.Shared = core.Shared
	if err = h.lockReadRevision(rev); err != nil {
		return TaskDelta{}, err
	}
	defer h.mu.RUnlock()
	if s.owner != h.auth.owner() || h.auth.offline() || ctx.Err() != nil {
		return TaskDelta{}, errGone
	}
	return update, nil
}
