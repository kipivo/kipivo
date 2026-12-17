package main

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/account"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/workspace"
)

// MyGo binds these receivers once. The account gate leases them to each call
// and takes exclusive ownership while replacing the underlying services.
type workspaceHost struct {
	routes           workspaceRoutes
	headless, remote bool
	root             string
	development      bool
	credentials      func(string) provider.CredentialStore
	workspaceMount
}

// All profile-scoped state is replaced together under Account.gate. MyGo
// holds addresses of the receiver fields, never a copy of the mount.
type workspaceMount struct {
	owner       string
	runtime     *workspace.Runtime
	events      *wakeStream
	unsubscribe func()
	chat        Chat
	tasks       Tasks
	providers   Providers
	bots        Bots
	automations Automations
	schedules   Schedules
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

func (a *Account) openWorkspace(ctx context.Context, owner string) error {
	a.gate.Lock()
	defer a.gate.Unlock()
	h := a.host
	if h == nil || h.owner == owner {
		return nil
	}
	// Losing a replacement mount must not leave the old page authorized.
	a.active.Store(nil)
	a.closeLocked()
	if h.root == "" || !h.remote && h.credentials == nil {
		return apperr.New(apperr.CodeStorageUnavailable, "workspace.unavailable")
	}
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
		if _, err := localrpc.Call(ctx, h.root, owner, "activate"); err != nil {
			return err
		}
		h.owner = owner
	} else if err := h.openLocal(ctx, owner, dir); err != nil {
		return err
	}
	if !h.headless {
		var err error
		a.queue, err = account.OpenOfflineSyncQueue(dir)
		if err != nil {
			log.Print("preference queue unavailable")
		}
	}
	if err := ctx.Err(); err != nil {
		a.closeLocked()
		return err
	}
	if !h.headless {
		h.unsubscribe = h.subscribe(a.deliverWake)
	}
	if h.runtime != nil {
		// The owner outlives this page or daemon activation request.
		h.runtime.Schedules.Start(context.Background())
		if !h.headless {
			h.runtime.Runs.WarmWorker()
		}
	}
	return nil
}

func (h *workspaceHost) openLocal(ctx context.Context, owner, dir string) error {
	keys := h.credentials(storage.DesktopIdentifier + ".provider." + owner)
	rt, err := workspace.Open(ctx, dir, workspace.Config{
		ProviderKeys:   keys,
		SearchKeys:     h.credentials(storage.DesktopIdentifier + ".search." + owner),
		SearchEndpoint: os.Getenv("KIPIVO_SEARCH_ENDPOINT"),
	})
	if err != nil {
		return err
	}
	feed := newWakeStream()
	refresh := func() { feed.publish(wake{Owner: owner, Refresh: true}) }
	publish := func(id string, finished bool) {
		ev := wake{Owner: owner, ScheduleChanged: id}
		if finished && h.schedules.notifications.Load() {
			ev.Occurrence = id
		}
		feed.publish(ev)
	}
	changed := func(id string) { publish(id, false) }
	h.workspaceMount = workspaceMount{
		owner: owner, runtime: rt, events: feed,
		chat:        Chat{service: rt.Chat, runs: rt.Runs, store: rt.Store, dataDir: dir, changed: refresh},
		tasks:       Tasks{runs: rt.Runs, store: rt.Store, changed: refresh},
		providers:   Providers{search: rt.Search, store: rt.Store, creds: keys, runs: rt.Runs},
		bots:        Bots{runs: rt.Runs, store: rt.Store, evaluator: rt.Permissions},
		automations: Automations{store: rt.Store, changed: changed},
		schedules:   Schedules{headless: h.headless, store: rt.Store, service: rt.Schedules, publish: publish},
	}
	enabled, err := rt.Store.Notifications(ctx)
	if err != nil {
		log.Print("schedule notification preference unavailable")
	}
	h.schedules.notifications.Store(enabled && err == nil)
	rt.Runs.SetEventSink(func(ev storage.RunEvent) {
		feed.publish(wake{Owner: owner, RunID: ev.RunID, Seq: ev.Seq, Kind: ev.Kind})
	})
	rt.Schedules.OnChanged = changed
	rt.Schedules.OnResult = func(id string) { publish(id, true) }
	return nil
}

func (a *Account) closeLocked() {
	h := a.host
	if h == nil || h.owner == "" {
		return
	}
	if h.unsubscribe != nil {
		h.unsubscribe()
	}
	if h.runtime != nil {
		h.events.close()
		if err := h.runtime.Close(); err != nil {
			log.Print("workspace shutdown failed")
		}
	} else if h.remote && !a.stopped {
		// A GUI quit only detaches. Sign-out explicitly locks the daemon.
		if _, err := localrpc.Call(context.Background(), h.root, h.owner, "lock"); err != nil {
			log.Print("daemon workspace lock unavailable")
		}
	}
	h.workspaceMount = workspaceMount{}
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
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	if h := a.host; h != nil && h.remote && h.owner != "" {
		s, err := localrpc.Inspect(ctx, h.root)
		if err != nil || s.Owner != h.owner {
			return workSummary{}, localrpc.ErrUnavailable
		}
		return workSummary{signedIn: true, activeRuns: s.Runs, enabledSchedules: s.Schedules, unread: s.Unread}, nil
	}
	return a.host.localWorkSummary(ctx)
}

func (h *workspaceHost) localWorkSummary(ctx context.Context) (workSummary, error) {
	if h == nil || h.runtime == nil {
		return workSummary{}, nil
	}
	active, enabled, err := h.runtime.Store.WorkCounts(ctx)
	if err != nil {
		return workSummary{}, err
	}
	unread, err := h.runtime.Store.Unread(ctx)
	return workSummary{signedIn: true, activeRuns: active, enabledSchedules: enabled, unread: unread}, err
}
