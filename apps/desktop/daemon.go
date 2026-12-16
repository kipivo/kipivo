//go:build !js

package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/signal"
	"reflect"
	"strings"
	"syscall"
	"time"

	"github.com/egoist/mygo"
	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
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

type wake struct {
	Owner, RunID, Occurrence string
	Seq                      int64
}

func (h *workspaceHost) publish(w wake) {
	select {
	case h.events <- w:
	default:
	} // SQLite replay covers coalesced wakeups.
}
func (a *Account) subscribe(ctx context.Context, owner string) {
	for ctx.Err() == nil {
		data, err := localrpc.Call(ctx, a.host.root, owner, "watch")
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
				continue
			}
		}
		var ev wake
		if json.Unmarshal(data, &ev) != nil || ctx.Err() != nil || ev.Owner != owner {
			continue
		}
		if ev.RunID != "" && a.owns(owner) {
			_ = ChatRunEvent.Broadcast(storage.RunEvent{RunID: ev.RunID, Seq: ev.Seq})
		}
		if ev.Occurrence != "" {
			showResult(owner + ":" + ev.Occurrence)
		}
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
			origin, err := a.ServiceURL()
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
			a.gate.RUnlock()
			select {
			case ev := <-h.events:
				if ev.Owner == r.Owner {
					return ev, nil
				}
			case <-ctx.Done():
			case <-time.After(5 * time.Second):
			}
			return wake{}, nil
		}
		defer a.gate.RUnlock()
		if r.Method == "run" {
			var in localrpc.Run
			if len(r.Args) != 1 || json.Unmarshal(r.Args[0], &in) != nil || in.Bot == "" || in.Model == "" || in.Provider == "" || len(in.Prompt) > 65536 || strings.TrimSpace(in.Prompt) == "" {
				return nil, localrpc.ErrUnavailable
			}
			conv, err := h.chat.CreateConversation(chat.CreateInput{Title: "CLI", BotID: in.Bot})
			if err != nil {
				return nil, err
			}
			run, err := h.chat.runs.StartRun(ctx, agent.StartRunInput{ClientRequestID: "cli_" + uuid.NewString(), ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Intent: agent.IntentSend, Trigger: storage.TriggerScheduled, ProviderID: in.Provider, ModelID: in.Model, Content: in.Prompt})
			if err != nil {
				return nil, err
			}
			return map[string]string{"conversationId": conv.ID, "runId": run}, nil
		}
		return h.invoke(r)
	}
}

func (h *workspaceHost) invoke(r localrpc.Request) (any, error) {
	service, method, ok := strings.Cut(r.Method, ".")
	receivers := map[string]any{"Chat": &h.chat, "Bots": &h.bots, "Permissions": &h.permissions, "Providers": &h.providers, "Schedules": &h.schedules, "Automations": &h.automations}
	receiver := receivers[service]
	if !ok || receiver == nil || r.Method == "Schedules.TakeFocus" {
		return nil, localrpc.ErrUnavailable
	}
	// Only the exported methods of bound workspace receivers are eligible.
	// Match MyGo's typed arguments before invoking a receiver.
	fn := reflect.ValueOf(receiver).MethodByName(method)
	if !fn.IsValid() || fn.Type().NumIn() != len(r.Args) {
		return nil, localrpc.ErrUnavailable
	}
	args := make([]reflect.Value, len(r.Args))
	for i, data := range r.Args {
		arg := reflect.New(fn.Type().In(i))
		if json.Unmarshal(data, arg.Interface()) != nil {
			return nil, localrpc.ErrUnavailable
		}
		args[i] = arg.Elem()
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
