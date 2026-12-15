package main

import (
	"context"
	"path/filepath"
	"testing"

	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/storage/sqlite"
)

func TestPermissionsBridgeIndependentWebTogglesPersistAcrossReopen(t *testing.T) {
	ctx := context.Background()
	dbDir := filepath.Join(t.TempDir(), "perm-bridge")

	openBridge := func() (*sqlite.Store, *Permissions) {
		store, err := sqlite.Open(ctx, dbDir)
		if err != nil {
			t.Fatalf("open sqlite: %v", err)
		}
		grants := store.GrantStore()
		return store, &Permissions{
			store:     store,
			grants:    grants,
			evaluator: permissions.NewEvaluator(grants),
		}
	}

	store1, bridge1 := openBridge()
	initial, err := bridge1.GetDefaultBotWebPermissions()
	if err != nil {
		t.Fatalf("initial get: %v", err)
	}
	if initial.WebSearch || initial.FetchContent {
		t.Fatalf("expected both permissions off initially, got %+v", initial)
	}

	// Enable web_search only; fetch_content must remain false.
	afterSearch, err := bridge1.SetDefaultBotWebPermission(SetBotWebPermissionInput{
		Capability: "web_search",
		Enabled:    true,
	})
	if err != nil {
		t.Fatalf("enable web_search: %v", err)
	}
	if !afterSearch.WebSearch || afterSearch.FetchContent {
		t.Fatalf("expected web_search=true, fetch_content=false, got %+v", afterSearch)
	}

	// Reject unknown capability.
	if _, err := bridge1.SetDefaultBotWebPermission(SetBotWebPermissionInput{
		Capability: "shell_exec",
		Enabled:    true,
	}); err == nil {
		t.Fatalf("expected error on unsupported capability")
	}

	_ = store1.Close()

	// Reopen and verify persistence, then revoke.
	store2, bridge2 := openBridge()
	defer func() { _ = store2.Close() }()

	reloaded, err := bridge2.GetDefaultBotWebPermissions()
	if err != nil {
		t.Fatalf("reloaded get: %v", err)
	}
	if !reloaded.WebSearch || reloaded.FetchContent {
		t.Fatalf("expected persisted web_search=true, fetch_content=false, got %+v", reloaded)
	}

	revoked, err := bridge2.SetDefaultBotWebPermission(SetBotWebPermissionInput{
		Capability: "web_search",
		Enabled:    false,
	})
	if err != nil {
		t.Fatalf("revoke web_search: %v", err)
	}
	if revoked.WebSearch || revoked.FetchContent {
		t.Fatalf("expected both false after revoke, got %+v", revoked)
	}
}
