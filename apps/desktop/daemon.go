//go:build !js

package main

import (
	"context"
	"encoding/json"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/egoist/mygo"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/storage"
)

// The daemon has no WebView. A verified account leases the same workspace
// services that an in-process desktop would use. The page cannot issue control
// requests or choose the profile, socket address or handler.
func runDaemon() error {
	config, err := resolveDesktopConfig()
	if err != nil {
		return err
	}
	if config.dataDir == "" {
		return localrpc.ErrUnavailable
	}
	config.headless = true
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	app, watch := newDesktopApp(ctx, config)
	defer app.cleanup()
	return localrpc.Serve(ctx, config.dataDir, app.account.daemonHandler(stop), func() { app.account.activateAtLogin(watch) })
}

func (a *Account) subscribe(ctx context.Context, owner string, local *wakeStream) {
	var cursor wakeCursor
	for ctx.Err() == nil {
		var ev wake
		if local != nil {
			var err error
			ev, err = local.next(ctx, owner, cursor)
			if err != nil {
				return
			}
		} else {
			data, err := localrpc.Call(ctx, a.host.root, owner, "watch", cursor)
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
		active := a.owns(owner)
		if (ev.RunID != "" || ev.Refresh) && active {
			_ = ChatRunEvent.Broadcast(storage.RunEvent{RunID: ev.RunID, Seq: ev.Seq, Kind: ev.Kind})
		}
		ev.deliverSchedule(active, ScheduleChangedEvent.Broadcast, showResult)
	}
}

func (a *Account) daemonHandler(stop func()) localrpc.Handler {
	return func(ctx context.Context, r localrpc.Request) (any, error) {
		h := a.host
		denied := apperr.New(apperr.CodeInvalidCredentials, "account.not_signed_in")
		switch r.Method {
		case "status", "stop", "activate", "lock":
			if len(r.Args) != 0 {
				return nil, localrpc.ErrUnavailable
			}
		}
		switch r.Method {
		case "status":
			a.gate.RLock()
			defer a.gate.RUnlock()
			status := localrpc.Status{Version: mygo.App.Version(), Owner: h.owner}
			if h.store != nil {
				var err error
				status.Runs, status.Schedules, err = h.store.WorkCounts(ctx)
				if err != nil {
					return nil, err
				}
				status.Unread, err = h.store.Unread(ctx)
				if err != nil {
					return nil, err
				}
			}
			return status, nil
		case "stop":
			stop()
			return true, nil
		case "activate", "lock":
			a.mu.Lock()
			defer a.mu.Unlock()
			if a.stopped || r.Owner == "" {
				return nil, denied
			}
			if r.Method == "lock" {
				if h.owner != r.Owner {
					return nil, denied
				}
				a.deactivate()
				return true, nil
			}
			origin, err := a.serviceURL()
			if err != nil {
				return nil, denied
			}
			user, err := a.client.CheckSession(ctx, origin)
			if err != nil {
				return nil, err
			}
			if user == nil || preferenceOwner(origin, user.ID) != r.Owner {
				return nil, denied
			}
			return true, a.activateBackground(ctx, r.Owner)
		}
		a.gate.RLock()
		if r.Owner == "" || r.Owner != h.owner || h.store == nil {
			a.gate.RUnlock()
			return nil, denied
		}
		if r.Method == "watch" {
			feed := h.events
			a.gate.RUnlock()
			var cursor wakeCursor
			if feed == nil || localrpc.Decode(r.Args, &cursor) != nil {
				return nil, localrpc.ErrUnavailable
			}
			return feed.next(ctx, r.Owner, cursor)
		}
		defer a.gate.RUnlock()
		switch r.Method {
		case "run", "retry", "receipt":
			m, err := h.tasks.ready()
			if err != nil || len(r.Args) != 1 {
				return nil, localrpc.ErrUnavailable
			}
			if r.Method == "receipt" {
				var id string
				if localrpc.Decode(r.Args, &id) != nil {
					return nil, localrpc.ErrUnavailable
				}
				return m.DetachedReceipt(ctx, id)
			}
			var in localrpc.Run
			if localrpc.Decode(r.Args, &in) != nil {
				return nil, localrpc.ErrUnavailable
			}
			return m.StartDetached(ctx, agent.DetachedRequest{RequestID: in.RequestID, BotID: in.Bot, ProviderID: in.Provider, ModelID: in.Model, Prompt: in.Prompt, TokenLimit: in.TokenLimit}, r.Method == "retry")
		}
		return h.invoke(ctx, r)
	}
}
