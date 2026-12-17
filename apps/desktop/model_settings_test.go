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
	_, err = p.ListModels(t.Context(), rec.ID)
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
	_, listErr := p.ListModels(t.Context(), rec.ID)
	_, inspectErr := p.InspectModel(t.Context(), rec.ID, "test")
	for _, err := range []error{listErr, inspectErr} {
		if err == nil || err.Error() != "STORAGE_UNAVAILABLE: provider.keychain_locked" {
			t.Fatal("locked credentials were misreported")
		}
	}
}

func TestAdvertisedToolsRespectExplicitSettingsAndEndpointChange(t *testing.T) {
	a := testHost(t)
	if err := a.activate(a.windowContext(), preferenceOwner("https://one.invalid", "catalog")); err != nil {
		t.Fatal(err)
	}
	p := &a.host.providers
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"data":[{"id":"a","capabilities":{"tool_calls":true}},{"id":"b","supported_parameters":["tools"]},{"id":"c","capabilities":{"tool_calls":false},"supported_parameters":["tools"]},{"id":"d"}]}`)
	}))
	defer srv.Close()
	rec, err := p.SaveProvider(SaveProviderInput{DisplayName: "fixture", Endpoint: srv.URL, APIKey: "synthetic"})
	if err != nil {
		t.Fatal(err)
	}
	check := func(model string, want bool) {
		t.Helper()
		spec, err := p.ResolveModelCapabilities(rec.ID, model)
		if err != nil || spec.Capabilities.ToolCalls != want {
			t.Fatal("wrong capability", model, want, err)
		}
	}
	if _, err := p.InspectModel(t.Context(), rec.ID, "a"); err != nil {
		t.Fatal(err)
	}
	check("a", false)
	if _, err := p.ListModels(t.Context(), rec.ID); err != nil {
		t.Fatal(err)
	}
	check("a", true)
	check("b", true)
	check("c", false)
	check("d", false)
	check("unknown", false)
	for _, model := range []string{"a", "unknown"} {
		spec, err := p.ResolveModelCapabilities(rec.ID, model)
		if err != nil || spec.Capabilities.MaxOutputTokens != 0 {
			t.Fatal("unexpected default output cap", model, err)
		}
	}
	if _, err := p.SaveModelSettings(storage.ModelSettings{ProviderID: rec.ID, ModelID: "a", ContextWindow: 8192, MaxOutputTokens: 1024, ToolCalls: false}); err != nil {
		t.Fatal(err)
	}
	if _, err := p.ListModels(t.Context(), rec.ID); err != nil {
		t.Fatal(err)
	}
	check("a", false)
	settings := storage.ModelSettings{ProviderID: rec.ID, ModelID: "a", ContextWindow: 8192, MaxOutputTokens: 1024, TokenCounter: "o200k_base"}
	configured, err := p.SaveModelSettings(settings)
	if err != nil || !configured.CounterOverride || configured.TokenCounter != "o200k_base" {
		t.Fatal("custom tokenizer setting lost", err)
	}
	settings.MaxOutputTokens = 0
	auto, err := p.SaveModelSettings(settings)
	if err != nil || auto.Capabilities.MaxOutputTokens != 0 || auto.Capabilities.ToolCalls || auto.TokenCounter != settings.TokenCounter || auto.CapabilityRevision == configured.CapabilityRevision {
		t.Fatal("automatic output did not preserve other settings", err)
	}
	for _, invalid := range []int{-1, settings.ContextWindow - 256} {
		bad := settings
		bad.MaxOutputTokens = invalid
		if _, err := p.SaveModelSettings(bad); err == nil {
			t.Fatal("accepted invalid output cap", invalid)
		}
	}
	if persisted, err := a.host.runtime.Store.Providers().ModelSettings(t.Context(), rec.ID, settings.ModelID); err != nil || persisted != settings {
		t.Fatal("automatic output setting not durable", err)
	}
	settings.TokenCounter = "unsupported"
	if _, err = p.SaveModelSettings(settings); err == nil {
		t.Fatal("unsupported tokenizer accepted")
	}
	peer, err := p.ResolveModelCapabilities(rec.ID, "b")
	if err != nil || peer.CounterOverride || peer.TokenCounter != "estimate" {
		t.Fatal("tokenizer crossed model", err)
	}
	repo := a.host.runtime.Store.Providers()
	old, err := repo.Get(t.Context(), rec.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.SaveProvider(SaveProviderInput{ID: rec.ID, DisplayName: "fixture", Endpoint: srv.URL + "/v2", APIKey: "next"}); err != nil {
		t.Fatal(err)
	}
	check("b", false)
	if err := repo.CacheToolModels(t.Context(), rec.ID, old.CredentialRef, []string{"b"}); err == nil {
		t.Fatal("stale catalog accepted")
	}
	check("b", false)
}
