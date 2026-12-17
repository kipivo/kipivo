//go:build !js

package main

import (
	"context"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"os"
	"os/signal"
	"reflect"
	"strings"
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
			if feed == nil || len(r.Args) != 1 || json.Unmarshal(r.Args[0], &cursor) != nil {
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
				if json.Unmarshal(r.Args[0], &id) != nil {
					return nil, localrpc.ErrUnavailable
				}
				return m.DetachedReceipt(ctx, id)
			}
			var in localrpc.Run
			if json.Unmarshal(r.Args[0], &in) != nil {
				return nil, localrpc.ErrUnavailable
			}
			return m.StartDetached(ctx, agent.DetachedRequest{RequestID: in.RequestID, BotID: in.Bot, ProviderID: in.Provider, ModelID: in.Model, Prompt: in.Prompt, TokenLimit: in.TokenLimit}, r.Method == "retry")
		}
		return h.invoke(ctx, r)
	}
}

func (h *workspaceHost) invoke(ctx context.Context, r localrpc.Request) (any, error) {
	service, method, ok := strings.Cut(r.Method, ".")
	receivers := map[string]any{
		"Chat": &h.chat, "Tasks": &h.tasks, "Bots": &h.bots,
		"Providers": &h.providers, "Schedules": &h.schedules, "Automations": &h.automations,
	}
	receiver := receivers[service]
	if !ok || receiver == nil || r.Method == "Schedules.TakeFocus" {
		return nil, localrpc.ErrUnavailable
	}
	// Only the exported methods of bound workspace receivers are eligible.
	// Match MyGo's typed arguments before invoking a receiver.
	fn := reflect.ValueOf(receiver).MethodByName(method)
	if !fn.IsValid() {
		return nil, localrpc.ErrUnavailable
	}
	// MyGo injects the per-call context before the page arguments. The
	// socket request owns its lifetime and cannot supply it in JSON.
	sig := fn.Type()
	args := make([]reflect.Value, 0, sig.NumIn())
	if sig.NumIn() > 0 && sig.In(0) == reflect.TypeFor[context.Context]() {
		args = append(args, reflect.ValueOf(ctx))
	}
	if sig.NumIn() != len(args)+len(r.Args) {
		return nil, localrpc.ErrUnavailable
	}
	for _, data := range r.Args {
		arg := reflect.New(sig.In(len(args)))
		switch arg.Interface().(type) {
		case *ChatCommand, *ChatQuery, *TaskCommand, *TaskQuery, *CatalogCommand, *ScheduleQuery, *ScheduleCommand:
			// Decode closed operation keys exactly as MyGo does. The v1
			// decoder merges case variants and accepts duplicate keys.
			if jsonv2.Unmarshal(data, arg.Interface()) != nil {
				return nil, localrpc.ErrUnavailable
			}
		default:
			if json.Unmarshal(data, arg.Interface()) != nil {
				return nil, localrpc.ErrUnavailable
			}
		}
		args = append(args, arg.Elem())
	}
	values := fn.Call(args)
	if n := len(values); n > 0 && values[n-1].Type() == reflect.TypeFor[error]() {
		if !values[n-1].IsNil() {
			return nil, values[n-1].Interface().(error)
		}
		values = values[:n-1]
	}
	if len(values) == 1 {
		return values[0].Interface(), nil
	}
	if len(values) == 0 {
		return nil, nil
	}
	return nil, errors.New("unsupported bridge signature")
}
