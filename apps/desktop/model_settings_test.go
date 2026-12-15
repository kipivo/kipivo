package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

type unreadableProviderKey struct{ provider.CredentialStore }

func (unreadableProviderKey) Get(context.Context, string) (string, error) {
	return "", fmt.Errorf("private diagnostic: %w", apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_locked"))
}

func TestCatalogDistinguishesLockedAndMissingKeys(t *testing.T) {
	ctx := t.Context()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("catalog request without a readable key")
	}))
	defer srv.Close()
	rec := storage.ProviderRecord{ID: "demo", DisplayName: "demo", Endpoint: srv.URL, CredentialRef: "ref"}
	if err := store.Providers().Upsert(ctx, rec); err != nil {
		t.Fatal(err)
	}
	creds := provider.NewMemoryCredentialStore()
	p := &Providers{store: store, creds: creds, runs: agent.NewManager(store)}
	_, err = p.ListModels(rec.ID)
	if failure, ok := errors.AsType[*apperr.Error](err); !ok || failure.DisplayKey != "provider.missing_credentials" {
		t.Fatal("missing key reported incorrectly")
	}
	if err := creds.Put(ctx, rec.CredentialRef, "fixture"); err != nil {
		t.Fatal(err)
	}
	p.creds = unreadableProviderKey{creds}
	if !p.providerView(ctx, rec).HasCredential {
		t.Fatal("expected a visible keychain entry")
	}
	_, listErr := p.ListModels(rec.ID)
	_, inspectErr := p.InspectModel(rec.ID, "test")
	for _, err := range []error{listErr, inspectErr} {
		if err == nil || err.Error() != "STORAGE_UNAVAILABLE: provider.keychain_locked" {
			t.Fatal("locked credentials were misreported")
		}
	}
}
