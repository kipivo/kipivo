// Package workspace assembles the single execution owner of a verified
// profile. It has no dependency on a window, account session or RPC transport.
package workspace

import (
	"context"
	"errors"
	"log"
	"os"
	"strings"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/scheduler"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/tools"
)

// Config contains only credentials already scoped to the selected profile.
type Config struct {
	ProviderKeys   provider.CredentialStore
	SearchKeys     provider.CredentialStore
	SearchEndpoint string
}

// Runtime owns the writer lock and every service that can write to the store.
type Runtime struct {
	Store       *sqlite.Store
	Chat        chat.Service
	Runs        *agent.Manager
	Permissions *permissions.Evaluator
	Schedules   *scheduler.Service
	Search      *Search
}

// Open recovers a profile without starting any producers. The caller installs
// listeners and starts the scheduler only after accepting the new mount.
func Open(ctx context.Context, dir string, cfg Config) (*Runtime, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if cfg.ProviderKeys == nil || cfg.SearchKeys == nil {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "workspace.unavailable")
	}
	store, err := sqlite.Open(ctx, dir)
	if err != nil {
		return nil, err
	}
	endpoint := strings.TrimSpace(cfg.SearchEndpoint)
	w := &Runtime{
		Store:       store,
		Chat:        chat.NewService(store),
		Runs:        agent.NewManager(store, provider.NewFixtureAdapter(provider.FixtureProviderID)),
		Permissions: permissions.NewEvaluator(store.GrantStore()),
		Search:      &Search{store: store, creds: cfg.SearchKeys, customEndpoint: endpoint != ""},
	}
	w.Schedules = scheduler.NewService(store, w.Chat, w.Runs)
	w.Runs.SetBotTools(w.botTools)
	w.Runs.SetToolRuntime(tools.NewDefaultRegistry(nil), w.Permissions, &tools.ProviderScopedExecutor{
		FixtureProviderID: provider.FixtureProviderID,
		Fixture:           tools.NewFixtureWebExecutor(),
		Live:              tools.NewConfiguredWebExecutor(endpoint, w.Search.Load),
	})
	if err := w.recover(ctx, cfg.ProviderKeys); err != nil {
		return nil, errors.Join(err, w.Close())
	}
	// File cleanup can resume on the next startup or at the user's request.
	if _, _, err := sqlite.SweepPendingCleanups(ctx, store, dir, os.Remove); err != nil {
		log.Print("pending attachment cleanup deferred")
	}
	if err := ctx.Err(); err != nil {
		return nil, errors.Join(err, w.Close())
	}
	return w, nil
}

func (w *Runtime) botTools(ctx context.Context, bot string) ([]tools.ToolSpec, error) {
	local, err := w.Store.Plugins().Tools(ctx, bot)
	if err != nil {
		return nil, err
	}
	mcp, err := w.Store.MCP().Tools(ctx, bot)
	if err != nil {
		return nil, err
	}
	return append(local, mcp...), nil
}

func (w *Runtime) recover(ctx context.Context, keys provider.CredentialStore) error {
	if err := w.Runs.RecoverInterrupted(ctx); err != nil {
		return err
	}
	models := w.Store.Providers()
	records, err := models.List(ctx)
	if err != nil {
		return err
	}
	for _, rec := range records {
		w.Runs.RegisterAdapter(provider.NewConfiguredAdapter(models, keys, rec))
	}
	// Reconciliation reads terminal run state. No schedule can dispatch
	// against a partially recovered store or an incomplete provider list.
	return w.Schedules.RecoverInterruptedOccurrences(ctx)
}

// Close stops admission, cancels active runs and joins occurrence watchers
// before releasing the database. A page cancellation cannot interrupt shutdown.
func (w *Runtime) Close() error {
	shutdownErr := w.Schedules.Shutdown(context.Background())
	return errors.Join(shutdownErr, w.Store.Close())
}
