package desktop

import (
	"context"
	"errors"
	"time"

	"kipivo/internal/host"
)

// One feed per revision. Slow consumers coalesce updates, then receive the
// newest immutable index. They never need to replay a missed mutation.
type taskFeed struct {
	stop    context.CancelFunc
	done    chan struct{}
	ready   chan struct{}
	latest  host.TaskIndex
	failure error
}

func reduce(previous host.TaskIndex, change host.TaskDelta) (host.TaskIndex, bool) {
	if change.Cursor == "" || !change.Reset && change.From != previous.Cursor {
		return host.TaskIndex{}, false
	}
	items := make(map[string]host.Task)
	if !change.Reset {
		for _, v := range previous.Items {
			items[v.ID] = v
		}
	}
	for _, v := range change.Items {
		items[v.ID] = v
	}
	out := host.TaskIndex{Cursor: change.Cursor, Unread: change.Unread, WorkspaceIDs: change.WorkspaceIDs,
		Paused: change.Paused, Running: change.Running, Shared: change.Shared, Items: []host.Task{}}
	for _, id := range change.Order {
		item, ok := items[id]
		if !ok {
			return host.TaskIndex{}, false
		}
		out.Items = append(out.Items, item)
		delete(items, id)
	}
	return out, true
}

func (s *Session) follow(ctx context.Context, f *taskFeed, rev int) {
	defer close(f.done)
	var prev host.TaskIndex
	backoff := 50 * time.Millisecond
	for ctx.Err() == nil {
		delta, err := s.backend.FollowTasks(ctx, rev, prev.Cursor)
		if ctx.Err() != nil {
			return
		}
		if err != nil && err.Error() == "BUSY" {
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			backoff = min(time.Second, 2*backoff)
			continue
		}
		next, ok := reduce(prev, delta)
		if err == nil && !ok {
			if prev.Cursor != "" {
				prev = host.TaskIndex{}
				continue
			}
			err = errors.New("TASK_FAILED")
		}
		s.mu.Lock()
		if s.feed != f {
			s.mu.Unlock()
			return
		}
		f.latest, f.failure = next, err
		close(f.ready)
		f.ready = make(chan struct{})
		s.mu.Unlock()
		if err != nil {
			return
		}
		backoff = 50 * time.Millisecond
		prev = next
	}
}

// WatchTasks starts with a snapshot. A matching cursor waits for a change
// or a liveness heartbeat, without tying up a foreground operation.
func (s *Session) WatchTasks(ctx context.Context, rev int, cursor string) (host.TaskIndex, error) {
	if err := ctx.Err(); err != nil {
		return host.TaskIndex{}, err
	}
	s.mu.Lock()
	if s.closed || rev != s.revision {
		s.mu.Unlock()
		return host.TaskIndex{}, errChanged
	}
	f := s.feed
	if f == nil || f.failure != nil {
		if f != nil {
			f.stop()
		}
		life, stop := context.WithCancel(context.Background())
		f = &taskFeed{stop: stop, ready: make(chan struct{}), done: make(chan struct{})}
		s.feed = f
		s.watchers.Go(func() { s.follow(life, f, rev) })
	}
	ready := f.ready
	wait := f.latest.Cursor == "" || f.latest.Cursor == cursor
	s.mu.Unlock()
	if wait {
		select {
		case <-ctx.Done():
			return host.TaskIndex{}, ctx.Err()
		case <-ready:
		case <-f.done:
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.feed != f || s.revision != rev {
		return host.TaskIndex{}, errChanged
	}
	if err := ctx.Err(); err != nil {
		return host.TaskIndex{}, err
	}
	return f.latest, f.failure
}
