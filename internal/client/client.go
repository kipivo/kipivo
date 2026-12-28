// Package client projects one native Host into a desktop window, TUI or CLI.
// It owns request identity, local view lifetime and reconnect policy. The
// Host remains the only authority for grants, data and provider execution.
package client

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"sync"

	"kipivo/internal/host"
)

type backend = host.Host

type Client struct {
	*backend
	mu       sync.Mutex
	revision int
	feed     *taskFeed
	watchers sync.WaitGroup
	closed   bool
}

var errChanged = errors.New("SESSION_CHANGED")

func New(runtime host.Runtime, dialogs host.Dialogs) *Client {
	c := &Client{}
	c.backend = host.NewObserved(runtime, dialogs, c.published)
	return c
}

func (c *Client) published(state host.State) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.revision = state.Revision
	if c.feed != nil {
		c.feed.stop()
		c.feed = nil
	}
}

func (c *Client) Close() {
	c.mu.Lock()
	c.closed = true
	f := c.feed
	c.feed = nil
	c.mu.Unlock()
	if f != nil {
		f.stop()
	}
	c.watchers.Wait()
	c.backend.Close()
}

// A caller that needs to recover across process restarts can supply its own
// stable key. New user actions, including explicit retries, get fresh keys.
func RequestID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func (c *Client) Send(ctx context.Context, r host.TurnRequest, emit func(host.TurnEvent) error) (host.State, error) {
	if r.RequestID == "" {
		r.RequestID = RequestID()
	}
	return c.backend.Send(ctx, r, emit)
}

func (c *Client) Retry(ctx context.Context, rev, index int, locale, id string, emit func(host.TurnEvent) error) (host.State, error) {
	if id == "" {
		id = RequestID()
	}
	return c.backend.RetryRequest(ctx, rev, index, locale, id, emit)
}

func (c *Client) Tasks(ctx context.Context, rev int, r host.TaskRequest) (host.TaskList, error) {
	if r.Mutation() && r.RequestID == "" {
		r.RequestID = RequestID()
	}
	return c.backend.Tasks(ctx, rev, r)
}

// Resolve exact IDs before names. An empty choice must never silently select
// a different model for a detached or revoked conversation.
func Model(state host.State, choice string) (string, bool) {
	active := choice == ""
	if active {
		choice = state.Active.Source
	}
	var id string
	ambiguous := false
	for _, p := range state.Profiles {
		if choice == p.ID {
			return p.ID, true
		}
		if !active && (strings.EqualFold(choice, p.Name) || choice == p.Model) {
			if id != "" {
				ambiguous = true
			}
			id = p.ID
		}
	}
	return id, id != "" && !ambiguous
}
