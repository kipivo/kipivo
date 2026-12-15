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
	root        string
	development bool
	credentials func(string) provider.CredentialStore
	owner       string
	chat        Chat
	providers   Providers
	permissions Permissions
	bots        Bots
	schedules   Schedules
	store       *sqlite.Store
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
	store, err := sqlite.Open(ctx, dir)
	if err != nil {
		return err
	}
	grants := store.GrantStore()
	policy := permissions.NewEvaluator(grants)
	runs := agent.NewManager(store, provider.NewFixtureAdapter(provider.FixtureProviderID))
	runs.SetToolRuntime(tools.NewDefaultRegistry(nil), policy, &tools.ProviderScopedExecutor{
		FixtureProviderID: provider.FixtureProviderID,
		Fixture:           tools.NewFixtureWebExecutor(),
		Live:              tools.NewLiveWebExecutor(os.Getenv("KIPIVO_SEARCH_ENDPOINT"), nil),
	})
	runs.SetEventSink(func(ev storage.RunEvent) {
		if a.owns(owner) {
			_ = ChatRunEvent.Broadcast(ev)
		}
	})
	chatSvc := chat.NewService(store)
	sched := scheduler.NewService(store, chatSvc, runs)
	h.store = store
	h.chat = Chat{service: chatSvc, runs: runs, store: store, dataDir: dir}
	h.providers = Providers{store: store, creds: h.credentials(storage.DesktopIdentifier + ".provider." + owner), runs: runs}
	h.permissions = Permissions{store: store, grants: grants, evaluator: policy}
	h.bots = Bots{store: store, grants: grants, evaluator: policy}
	h.schedules.store = store
	h.schedules.service = sched
	sched.OnResult = func(id string) { h.schedules.notify(owner + ":" + id) }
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
	a.queue, err = account.OpenOfflineSyncQueue(dir)
	if err != nil {
		log.Print("preference queue unavailable")
	}
	h.owner = owner
	if err := cancelCtx.Err(); err != nil {
		a.closeLocked()
		return err
	}
	sched.Start(ctx)
	return nil
}

func (a *Account) closeLocked() {
	h := a.host
	if h == nil || h.store == nil {
		return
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
	h.chat = Chat{}
	h.providers = Providers{}
	h.permissions = Permissions{}
	h.bots = Bots{}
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
	signedIn                     bool
	activeRuns, enabledSchedules int
}

// The quit listener runs on the native UI thread. Don't wait for an account
// transition, and distinguish an unavailable snapshot from an idle workspace.
func (a *Account) activeWorkSummary() (workSummary, error) {
	if !a.gate.TryRLock() {
		return workSummary{}, apperr.New(apperr.CodeStorageUnavailable, "workspace.unavailable")
	}
	defer a.gate.RUnlock()
	if a.host == nil || a.host.store == nil {
		return workSummary{}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	active, enabled, err := a.host.store.WorkCounts(ctx)
	if err != nil {
		return workSummary{}, err
	}
	return workSummary{signedIn: true, activeRuns: active, enabledSchedules: enabled}, nil
}
