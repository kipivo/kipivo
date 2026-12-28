package client

import (
	"context"
	"errors"
	"slices"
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

func (c *Client) follow(ctx context.Context, f *taskFeed, rev int) {
	defer close(f.done)
	var prev host.TaskIndex
	backoff := 50 * time.Millisecond
	for ctx.Err() == nil {
		delta, err := c.backend.FollowTasks(ctx, rev, prev.Cursor)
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
		c.mu.Lock()
		if c.feed != f {
			c.mu.Unlock()
			return
		}
		f.latest, f.failure = next, err
		close(f.ready)
		f.ready = make(chan struct{})
		c.mu.Unlock()
		if err != nil {
			return
		}
		backoff = 50 * time.Millisecond
		prev = next
	}
}

// WatchTasks starts with a snapshot. A matching cursor waits for a change
// or a liveness heartbeat, without tying up a foreground operation.
func (c *Client) WatchTasks(ctx context.Context, rev int, cursor string) (host.TaskIndex, error) {
	if err := ctx.Err(); err != nil {
		return host.TaskIndex{}, err
	}
	c.mu.Lock()
	if c.closed || rev != c.revision {
		c.mu.Unlock()
		return host.TaskIndex{}, errChanged
	}
	f := c.feed
	if f == nil || f.failure != nil {
		if f != nil {
			f.stop()
		}
		life, stop := context.WithCancel(context.Background())
		f = &taskFeed{stop: stop, ready: make(chan struct{}), done: make(chan struct{})}
		c.feed = f
		c.watchers.Go(func() { c.follow(life, f, rev) })
	}
	ready := f.ready
	wait := f.latest.Cursor == "" || f.latest.Cursor == cursor
	c.mu.Unlock()
	if wait {
		select {
		case <-ctx.Done():
			return host.TaskIndex{}, ctx.Err()
		case <-ready:
		case <-f.done:
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.feed != f || c.revision != rev {
		return host.TaskIndex{}, errChanged
	}
	if err := ctx.Err(); err != nil {
		return host.TaskIndex{}, err
	}
	return f.latest, f.failure
}

var ErrNotFound = errors.New("NOT_FOUND")

func (c *Client) WaitTask(ctx context.Context, rev int, id string) (host.TaskList, error) {
	cursor := ""
	for {
		index, err := c.WatchTasks(ctx, rev, cursor)
		if err != nil {
			return host.TaskList{}, err
		}
		cursor = index.Cursor
		i := slices.IndexFunc(index.Items, func(t host.Task) bool { return t.ID == id })
		if i < 0 {
			return host.TaskList{}, ErrNotFound
		}
		t := index.Items[i]
		if t.Finished != 0 || t.Status == "done" || t.Status == "review" || t.Status == "failed" || t.Status == "canceled" || t.Status == "interrupted" {
			return c.Tasks(ctx, rev, host.TaskRequest{Action: "list", ID: id})
		}
	}
}
