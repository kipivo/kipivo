// Package desktop manages request identity and task subscriptions for a
// desktop window. The host owns permissions, data and provider execution.
package desktop

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"sync"

	"kipivo/internal/host"
)

type backend = host.Host

// Session connects one window to its host and tracks the active revision.
type Session struct {
	*backend
	mu       sync.Mutex
	revision int
	feed     *taskFeed
	watchers sync.WaitGroup
	closed   bool
}

var errChanged = errors.New("SESSION_CHANGED")

func NewSession(runtime host.Runtime, dialogs host.Dialogs) *Session {
	s := &Session{}
	s.backend = host.NewObserved(runtime, dialogs, s.published)
	return s
}

func (s *Session) published(state host.State) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.revision = state.Revision
	if s.feed != nil {
		s.feed.stop()
		s.feed = nil
	}
}

func (s *Session) Close() {
	s.mu.Lock()
	s.closed = true
	f := s.feed
	s.feed = nil
	s.mu.Unlock()
	if f != nil {
		f.stop()
	}
	s.watchers.Wait()
	s.backend.Close()
}

// RequestID creates a key for a new user action. Resubmissions can supply
// the original key to recover the same result after a restart.
func RequestID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func (s *Session) Send(ctx context.Context, r host.TurnRequest, emit func(host.TurnEvent) error) (host.State, error) {
	if r.RequestID == "" {
		r.RequestID = RequestID()
	}
	return s.backend.Send(ctx, r, emit)
}

func (s *Session) Retry(ctx context.Context, rev, index int, locale, id string, emit func(host.TurnEvent) error) (host.State, error) {
	if id == "" {
		id = RequestID()
	}
	return s.backend.RetryRequest(ctx, rev, index, locale, id, emit)
}

func (s *Session) Tasks(ctx context.Context, rev int, r host.TaskRequest) (host.TaskList, error) {
	if r.Mutation() && r.RequestID == "" {
		r.RequestID = RequestID()
	}
	return s.backend.Tasks(ctx, rev, r)
}
