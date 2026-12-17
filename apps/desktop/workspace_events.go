package main

import (
	"context"
	"encoding/json"
	"time"

	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/storage"
)

// Capture a local cursor before the first scheduler tick. A GUI attaching to
// a daemon requests a fresh snapshot, without replaying past OS notifications.
func (h *workspaceHost) subscribe(deliver func(context.Context, wake)) func() {
	root, owner, local := h.root, h.owner, h.events
	var cursor wakeCursor
	if local != nil {
		cursor = local.position()
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		for ctx.Err() == nil {
			var ev wake
			if local != nil {
				var err error
				ev, err = local.next(ctx, owner, cursor)
				if err != nil {
					return
				}
			} else {
				data, err := localrpc.Call(ctx, root, owner, "watch", cursor)
				if err != nil || json.Unmarshal(data, &ev) != nil || ev.Owner != owner {
					select {
					case <-ctx.Done():
						return
					case <-time.After(time.Second):
						continue
					}
				}
			}
			if ctx.Err() != nil {
				return
			}
			cursor = ev.Cursor
			deliver(ctx, ev)
		}
	}()
	return func() {
		cancel()
		<-done
	}
}

// The subscriber never takes the account or workspace locks. Shutdown can
// therefore cancel and join delivery before publishing another profile.
func (a *Account) deliverWake(ctx context.Context, ev wake) {
	active := a.owns(ev.Owner)
	if (ev.RunID != "" || ev.Refresh) && active {
		_ = ChatRunEvent.Broadcast(storage.RunEvent{RunID: ev.RunID, Seq: ev.Seq, Kind: ev.Kind})
	}
	ev.deliverSchedule(active, ScheduleChangedEvent.Broadcast, func(id string) { showResult(ctx, id) })
}
