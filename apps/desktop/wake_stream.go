package main

import (
	"context"
	"sync"
	"time"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/storage"
)

// A position belongs to a single mount. It is independent of durable per-run
// event sequences and carries no authority to read anything.
type wakeCursor struct {
	Mount    string
	Position uint64
}

type wake struct {
	Owner, RunID    string
	ScheduleChanged string
	// Occurrence authorizes a system notification, including on older GUI clients.
	Occurrence string
	Seq        int64
	Cursor     wakeCursor
	Kind       storage.RunEventKind
	Refresh    bool
}

// A missed wake invalidates the panel and inbox without replaying OS alerts.
func (w wake) deliverSchedule(active bool, changed func(string) error, notify func(string)) {
	id := w.ScheduleChanged
	if id == "" {
		id = w.Occurrence // Older daemons only sent notifications.
	}
	if active && (id != "" || w.Refresh) {
		_ = changed(id)
	}
	if w.Occurrence != "" {
		notify(w.Owner + ":" + w.Occurrence)
	}
}

// A bounded ring covers gaps between long polls without retaining per-client
// state. Closing changed wakes every waiter, including slower readers.
type wakeStream struct {
	mu      sync.Mutex
	ring    [128]wake
	cursor  wakeCursor
	changed chan struct{}
}

func newWakeStream() *wakeStream {
	return &wakeStream{cursor: wakeCursor{Mount: uuid.NewString()}, changed: make(chan struct{})}
}
func (s *wakeStream) publish(w wake) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.changed == nil {
		return
	}
	s.cursor.Position++
	w.Cursor = s.cursor
	s.ring[(s.cursor.Position-1)%uint64(len(s.ring))] = w
	close(s.changed)
	s.changed = make(chan struct{})
}

func (s *wakeStream) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.changed != nil {
		close(s.changed)
		s.changed = nil
	}
}

func (s *wakeStream) next(ctx context.Context, owner string, c wakeCursor) (wake, error) {
	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	for {
		s.mu.Lock()
		cur, changed := s.cursor, s.changed
		if changed == nil {
			s.mu.Unlock()
			return wake{}, localrpc.ErrUnavailable
		}
		if c.Mount != cur.Mount || c.Position > cur.Position || cur.Position-c.Position > uint64(len(s.ring)) {
			s.mu.Unlock()
			return wake{Owner: owner, Cursor: cur, Refresh: true}, nil
		}
		if c.Position < cur.Position {
			ev := s.ring[c.Position%uint64(len(s.ring))]
			s.mu.Unlock()
			if ev.Owner != owner {
				return wake{}, localrpc.ErrUnavailable
			}
			return ev, nil
		}
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			return wake{}, ctx.Err()
		case <-timer.C:
			return wake{Owner: owner, Cursor: c}, nil
		case <-changed:
		}
	}
}

func (s *wakeStream) position() wakeCursor {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cursor
}
