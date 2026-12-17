package main

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/account"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/scheduler"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/tools"
)

// MyGo binds these receivers once. The account gate leases them to each call
// and takes exclusive ownership while replacing the underlying services.
type workspaceHost struct {
	routes           workspaceRoutes
	headless, remote bool
	events           *wakeStream
	unsubscribe      context.CancelFunc
	root             string
	development      bool
	credentials      func(string) provider.CredentialStore
	owner            string
	chat             Chat
	tasks            Tasks
	providers        Providers
	bots             Bots
	automations      Automations
	schedules        Schedules
	store            *sqlite.Store
}

// Account.mu serializes identity changes. Never acquire it from a workspace
// call, scheduler callback or run event while holding the gate.
func (a *Account) activate(window context.Context, owner string) error {
	if err := window.Err(); err != nil {
		return err
	}
	if a.stopped || owner == "" {
		return apperr.New(apperr.CodeStorageUnavailable, "workspace.unavailable")
	}
	if a.owns(owner) {
		return nil
	}
	if err := a.openWorkspace(window, owner); err != nil {
		return err
	}
	a.window.mu.Lock()
	defer a.window.mu.Unlock()
	if err := window.Err(); err != nil {
		return err
	}
	a.loginRetry = loginRetry{}
	a.active.Store(&owner)
	return nil
}

// activateBackground opens a verified profile workspace for headless background
// scheduling (such as launch-at-login) without unlocking UI page access.
func (a *Account) activateBackground(ctx context.Context, owner string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if a.stopped || owner == "" {
		return apperr.New(apperr.CodeStorageUnavailable, "workspace.unavailable")
	}
	return a.openWorkspace(ctx, owner)
}

func (a *Account) openWorkspace(cancelCtx context.Context, owner string) error {
	a.gate.Lock()
	defer a.gate.Unlock()
	h := a.host
	if h == nil || h.owner == owner {
		return nil
	}
	a.closeLocked()
	if h.root == "" {
		return apperr.New(apperr.CodeStorageUnavailable, "workspace.unavailable")
	}
	ctx := context.Background()
	dir := filepath.Join(h.root, "profiles", owner)
	if h.development {
		if err := checkDevPaths(filepath.Join(h.root, "profiles"), owner); err != nil {
			return err
		}
		if err := checkDevPaths(dir, "kipivo.db", "kipivo.db-wal", "kipivo.db-shm", "kipivo.db-journal", "kipivo.lock", "pref_sync_queue.json"); err != nil {
			return err
		}
	}
	if h.remote {
		if _, err := localrpc.Call(cancelCtx, h.root, owner, "activate"); err != nil {
			return err
		}
		h.owner = owner
		a.queue, _ = account.OpenOfflineSyncQueue(dir)
		watch, stop := context.WithCancel(ctx)
		h.unsubscribe = stop
		go a.subscribe(watch, owner, nil)
		return nil
	}
	store, err := sqlite.Open(ctx, dir)
	if err != nil {
		return err
	}
	grants := store.GrantStore()
	policy := permissions.NewEvaluator(grants)
	runs := agent.NewManager(store, provider.NewFixtureAdapter(provider.FixtureProviderID))

	runs.SetBotTools(func(ctx context.Context, bot string) ([]tools.ToolSpec, error) {
		local, err := store.Plugins().Tools(ctx, bot)
		if err != nil {
			return nil, err
		}
		mcp, err := store.MCP().Tools(ctx, bot)
		if err != nil {
			return nil, err
		}
		return append(local, mcp...), nil
	})
	endpoint := strings.TrimSpace(os.Getenv("KIPIVO_SEARCH_ENDPOINT"))
	search := &webSearch{store: store, creds: h.credentials(storage.DesktopIdentifier + ".search." + owner), customEndpoint: endpoint != ""}
	runs.SetToolRuntime(tools.NewDefaultRegistry(nil), policy, &tools.ProviderScopedExecutor{
		FixtureProviderID: provider.FixtureProviderID,
		Fixture:           tools.NewFixtureWebExecutor(),
		Live:              tools.NewConfiguredWebExecutor(endpoint, search.load),
	})
	feed := newWakeStream()
	h.events = feed
	runs.SetEventSink(func(ev storage.RunEvent) {
		feed.publish(wake{Owner: owner, RunID: ev.RunID, Seq: ev.Seq, Kind: ev.Kind})
	})
	chatSvc := chat.NewService(store)
	sched := scheduler.NewService(store, chatSvc, runs)
	h.store = store
	changed := func() { feed.publish(wake{Owner: owner, Refresh: true}) }
	h.chat = Chat{service: chatSvc, runs: runs, store: store, dataDir: dir, changed: changed}
	h.tasks = Tasks{runs: runs, store: store, changed: changed}
	h.providers = Providers{search: search, store: store, creds: h.credentials(storage.DesktopIdentifier + ".provider." + owner), runs: runs}
	h.bots = Bots{runs: runs, store: store, evaluator: policy}
	h.automations = Automations{store: store, changed: func(id string) {
		if h.schedules.publish != nil {
			h.schedules.publish(id, false)
		}
	}}
	h.schedules.headless = h.headless
	h.schedules.store = store
	h.schedules.service = sched
	enabled, _ := store.Notifications(ctx)
	h.schedules.notifications.Store(enabled)
	publishSchedule := func(id string, finished bool) {
		ev := wake{Owner: owner, ScheduleChanged: id}
		if finished && h.schedules.notifications.Load() {
			ev.Occurrence = id
		}
		if h.headless {
			feed.publish(ev)
			return
		}
		ev.deliverSchedule(a.owns(owner), ScheduleChangedEvent.Broadcast, showResult)
	}
	h.schedules.publish = publishSchedule
	sched.OnChanged = func(id string) { publishSchedule(id, false) }
	sched.OnResult = func(id string) { publishSchedule(id, true) }
	if err = runs.RecoverInterrupted(ctx); err == nil {
		err = h.providers.loadSaved(ctx)
	}
	if err == nil {
		err = sched.RecoverInterruptedOccurrences(ctx)
	}
	if err != nil {
		a.closeLocked()
		return err
	}
	if _, _, err := sqlite.SweepPendingCleanups(ctx, store, dir, os.Remove); err != nil {
		log.Print("pending attachment cleanup deferred")
	}
	if !h.headless {
		a.queue, err = account.OpenOfflineSyncQueue(dir)
	}
	if err != nil {
		log.Print("preference queue unavailable")
	}
	h.owner = owner
	if err := cancelCtx.Err(); err != nil {
		a.closeLocked()
		return err
	}
	sched.Start(ctx)
	if !h.headless {
		go a.subscribe(ctx, owner, feed)
		runs.WarmWorker()
	}
	return nil
}

func (a *Account) closeLocked() {
	h := a.host
	if h != nil && h.remote && h.owner != "" {
		if h.unsubscribe != nil {
			h.unsubscribe()
			h.unsubscribe = nil
		}
		if !a.stopped {
			_, _ = localrpc.Call(context.Background(), h.root, h.owner, "lock")
		}
		h.schedules.TakeFocus()
		h.owner = ""
		a.queue = nil
		return
	}
	if h == nil || h.store == nil {
		return
	}
	if h.events != nil {
		h.events.close()
		h.events = nil
	}
	h.schedules.notifications.Store(false)
	if err := h.schedules.service.Shutdown(context.Background()); err != nil {
		log.Print("workspace shutdown failed")
	}
	if err := h.store.Close(); err != nil {
		log.Print("workspace store close failed")
	}
	h.schedules.TakeFocus()
	h.schedules.store = nil
	h.schedules.service = nil
	h.schedules.publish = nil
	h.chat = Chat{}
	h.tasks = Tasks{}
	h.providers = Providers{}
	h.bots = Bots{}
	h.automations = Automations{}
	h.store = nil
	h.owner = ""
	a.queue = nil
}

func (a *Account) deactivate() {
	a.loginRetry = loginRetry{}
	a.cancelSocialLocked()
	a.active.Store(nil)
	a.gate.Lock()
	defer a.gate.Unlock()
	a.closeLocked()
}

func (a *Account) shutdown() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.stopped = true
	a.deactivate()
}

func (a *Account) selectNotification(raw string) bool {
	owner, id, ok := strings.Cut(raw, ":")
	if !ok || owner == "" || !strings.HasPrefix(id, "occ_") {
		return false
	}
	a.gate.RLock()
	defer a.gate.RUnlock()
	if a.host == nil || a.host.owner != owner {
		return false
	}
	a.host.schedules.selectOccurrence(id)
	return true
}

// workspaceSignedIn reports whether a local account workspace is currently open.
func (a *Account) workspaceSignedIn() bool {
	if a == nil {
		return false
	}
	a.gate.RLock()
	defer a.gate.RUnlock()
	return a.host != nil && a.host.owner != ""
}

type workSummary struct {
	signedIn                             bool
	activeRuns, enabledSchedules, unread int
}

// The quit listener runs on the native UI thread. Don't wait for an account
// transition, and distinguish an unavailable snapshot from an idle workspace.
func (a *Account) activeWorkSummary() (workSummary, error) {
	if !a.gate.TryRLock() {
		return workSummary{}, apperr.New(apperr.CodeStorageUnavailable, "workspace.unavailable")
	}
	defer a.gate.RUnlock()
	if h := a.host; h != nil && h.remote && h.owner != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		defer cancel()
		s, err := localrpc.Inspect(ctx, h.root)
		if err != nil || s.Owner != h.owner {
			return workSummary{}, localrpc.ErrUnavailable
		}
		return workSummary{signedIn: true, activeRuns: s.Runs, enabledSchedules: s.Schedules, unread: s.Unread}, nil
	}
	if a.host == nil || a.host.store == nil {
		return workSummary{}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	active, enabled, err := a.host.store.WorkCounts(ctx)
	if err != nil {
		return workSummary{}, err
	}
	unread, err := a.host.store.Unread(ctx)
	return workSummary{signedIn: true, activeRuns: active, enabledSchedules: enabled, unread: unread}, err
}
