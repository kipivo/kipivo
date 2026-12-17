package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/tools"
)

func TestG4ConfiguredProviderNeverReceivesFixtureToolResults(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(ctx, filepath.Join(t.TempDir(), "g4-prov"))
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer store.Close()

	var sawToolsField bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if rawTools, ok := body["tools"]; ok && rawTools != nil {
			sawToolsField = true
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Plain text reply.\"}}]}\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()

	creds := provider.NewMemoryCredentialStore()
	runMgr := agent.NewManager(store, provider.NewFixtureAdapter(provider.FixtureProviderID))
	fixtureExec := tools.NewFixtureWebExecutor()
	scopedExec := &tools.ProviderScopedExecutor{
		FixtureProviderID: provider.FixtureProviderID,
		Fixture:           fixtureExec,
		Live:              nil,
	}
	runMgr.SetToolRuntime(tools.NewDefaultRegistry(nil), permissions.NewEvaluator(store.GrantStore()), scopedExec)

	provBridge := &Providers{
		store: store,
		creds: creds,
		runs:  runMgr,
	}

	saved, err := provBridge.SaveProvider(SaveProviderInput{
		DisplayName: "Local Compat",
		Endpoint:    srv.URL,
		APIKey:      "sk-test-g4",
	})
	if err != nil {
		t.Fatalf("save provider: %v", err)
	}

	svc := chat.NewService(store)
	conv, err := svc.CreateConversation(ctx, chat.CreateInput{Title: "G4 Test"})
	if err != nil {
		t.Fatalf("create conversation: %v", err)
	}

	// Unverified model must report ToolCalls=false and omit tools from the outbound request.
	unverifiedSpec, err := provBridge.ResolveModelCapabilities(saved.ID, "legacy-text-only")
	if err != nil || unverifiedSpec.Capabilities.ToolCalls {
		t.Fatalf("expected legacy-text-only ToolCalls=false, got %+v err=%v", unverifiedSpec, err)
	}
	unknown, err := provBridge.ResolveModelCapabilities(saved.ID, "gpt-4o-mini")
	if err != nil || unknown.Capabilities.ToolCalls {
		t.Fatal("a model name alone must not enable tools")
	}
	_, err = provBridge.SaveModelSettings(storage.ModelSettings{ProviderID: saved.ID, ModelID: "gpt-4o-mini", ToolCalls: true, ContextWindow: 64000, MaxOutputTokens: 2048})
	if err != nil {
		t.Fatal(err)
	}
	if err := provBridge.loadSaved(ctx); err != nil {
		t.Fatal(err)
	}
	verifiedSpec, err := provBridge.ResolveModelCapabilities(saved.ID, "gpt-4o-mini")
	if err != nil || !verifiedSpec.Capabilities.ToolCalls || verifiedSpec.Capabilities.ContextWindow != 64000 || verifiedSpec.Capabilities.MaxOutputTokens != 2048 {
		t.Fatalf("expected gpt-4o-mini ToolCalls=true, got %+v err=%v", verifiedSpec, err)
	}

	runID, err := runMgr.StartRun(ctx, agent.StartRunInput{
		ClientRequestID:  "req-g4-text",
		ConversationID:   conv.ID,
		ExpectedRevision: conv.SelectionRevision,
		Intent:           agent.IntentSend,
		Content:          "Hello configured provider",
		ProviderID:       saved.ID,
		ModelID:          "legacy-text-only",
	})
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	sub, err := runMgr.WatchRun(ctx, runID, 0)
	if err != nil {
		t.Fatalf("watch run: %v", err)
	}
	defer sub.Close()
	for range sub.Events() {
	}
	runMgr.Wait()

	if sawToolsField {
		t.Fatalf("expected zero tool definitions sent for unverified configured model")
	}

	// Direct execution check: configured provider must fail closed with 0 fixture dispatches.
	reg := tools.NewDefaultRegistry(nil)
	call, spec, err := reg.ValidateProposal("web_search", []byte(`{"query":"never fabricate"}`))
	if err != nil {
		t.Fatalf("validate proposal: %v", err)
	}
	_, execErr := scopedExec.Execute(tools.WithProviderID(ctx, saved.ID), call, spec)
	var ae *apperr.Error
	if execErr == nil || !isAppErrCode(execErr, apperr.CodeUnsupportedCapability, &ae) {
		t.Fatalf("expected UNSUPPORTED_CAPABILITY for configured provider without live executor, got %v", execErr)
	}
	if fixtureExec.TotalDispatches() != 0 {
		t.Fatalf("expected 0 fixture dispatches for configured provider, got %d", fixtureExec.TotalDispatches())
	}
}

func isAppErrCode(err error, code apperr.Code, target **apperr.Error) bool {
	if ae, ok := err.(*apperr.Error); ok {
		*target = ae
		return ae.Code == code
	}
	return false
}

func TestSaveProviderRejectsInvalidIDs(t *testing.T) {
	ctx := context.Background()
	store, err := sqlite.Open(ctx, filepath.Join(t.TempDir(), "prov-id"))
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer store.Close()

	creds := provider.NewMemoryCredentialStore()
	provBridge := &Providers{
		store: store,
		creds: creds,
		runs:  agent.NewManager(store, provider.NewFixtureAdapter(provider.FixtureProviderID)),
	}
	for _, badID := range []string{"../escape", "a/b", "has space", "bad\nid", "prov_" + string(make([]byte, 65))} {
		_, err := provBridge.SaveProvider(SaveProviderInput{
			ID:          badID,
			DisplayName: "Bad",
			Endpoint:    "https://api.example.com/v1",
			APIKey:      "sk-test",
		})
		if err == nil {
			t.Errorf("expected error for invalid provider ID %q", badID)
		}
		if has, _ := creds.Has(ctx, "provider/"+badID); has {
			t.Errorf("credential should not be written for invalid ID %q", badID)
		}
	}
}

type lockedProviderStore struct{ provider.CredentialStore }

func (lockedProviderStore) Has(context.Context, string) (bool, error) {
	return false, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_locked")
}

func TestProviderViewDistinguishesUnavailableAndMissingKeys(t *testing.T) {
	ctx := t.Context()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	creds := provider.NewMemoryCredentialStore()
	p := &Providers{store: store, creds: creds, runs: agent.NewManager(store, provider.NewFixtureAdapter(provider.FixtureProviderID))}
	input := SaveProviderInput{ID: "demo", DisplayName: "Demo", Endpoint: "https://example.invalid/v1", APIKey: "fixture"}
	if _, err := p.SaveProvider(input); err != nil {
		t.Fatal(err)
	}
	check := func(wantPresent, wantUnavailable bool) {
		t.Helper()
		views, err := p.ListProviders()
		if err != nil || len(views) != 2 || views[1].HasCredential != wantPresent || views[1].CredentialUnavailable != wantUnavailable {
			t.Fatalf("incorrect credential state: %v", err)
		}
	}
	p.creds = lockedProviderStore{creds}
	check(false, true)
	input.APIKey = "unexpected"
	if _, err := p.SaveProvider(input); err == nil {
		t.Fatal("updated unreadable key")
	}
	p.creds = creds
	check(true, false)
	rec, err := store.Providers().Get(ctx, input.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := creds.Get(ctx, rec.CredentialRef); err != nil || got != "fixture" {
		t.Fatal("original key lost")
	}
	if err := creds.Delete(ctx, rec.CredentialRef); err != nil {
		t.Fatal(err)
	}
	check(false, false)
}

func TestSaveProviderBindsCredentialsToDestination(t *testing.T) {
	ctx := t.Context()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	creds := provider.NewMemoryCredentialStore()
	p := &Providers{store: store, creds: creds, runs: agent.NewManager(store)}
	oldKey, newKey := rand.Text(), rand.Text()
	// Existing installations have a deterministic reference per provider ID.
	previous := storage.ProviderRecord{ID: "demo", DisplayName: "Demo", Endpoint: "https://example.invalid/v1", CredentialRef: "provider/demo"}
	if err := store.Providers().Upsert(ctx, previous); err != nil {
		t.Fatal(err)
	}
	if err := creds.Put(ctx, previous.CredentialRef, oldKey); err != nil {
		t.Fatal(err)
	}
	input := SaveProviderInput{ID: previous.ID, DisplayName: "Renamed", Endpoint: previous.Endpoint + "/"}
	if got, err := p.SaveProvider(input); err != nil || !got.HasCredential {
		t.Fatal("renaming a provider at the same destination lost its key")
	}
	for _, endpoint := range []string{"https://other.invalid/v1", "https://example.invalid/other"} {
		input.Endpoint, input.APIKey = endpoint, "  "
		if _, err := p.SaveProvider(input); err == nil {
			t.Fatal("changed destination without a new key")
		}
		rec, err := store.Providers().Get(ctx, previous.ID)
		if err != nil || rec.Endpoint != previous.Endpoint || rec.CredentialRef != previous.CredentialRef {
			t.Fatal("rejected save changed the provider")
		}
		if got, err := creds.Get(ctx, previous.CredentialRef); err != nil || got != oldKey {
			t.Fatal("rejected save changed the key")
		}
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+newKey {
			t.Error("wrong credential sent to the new endpoint")
		}
		fmt.Fprint(w, `{"data":[{"id":"test"}]}`)
	}))
	defer srv.Close()
	input.Endpoint, input.APIKey = srv.URL, newKey
	if _, err := p.SaveProvider(input); err != nil {
		t.Fatal(err)
	}
	if has, err := creds.Has(ctx, previous.CredentialRef); err != nil || has {
		t.Fatal("an adapter for the old destination can still read a credential")
	}
	if models, err := p.ListModels(t.Context(), previous.ID); err != nil || len(models) != 1 {
		t.Fatal("new destination cannot use the replacement key")
	}
}

func TestSaveProviderCannotAdoptAnOrphanedKey(t *testing.T) {
	ctx := t.Context()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	creds := provider.NewMemoryCredentialStore()
	if err := creds.Put(ctx, "provider/reused", rand.Text()); err != nil {
		t.Fatal(err)
	}
	p := &Providers{store: store, creds: creds, runs: agent.NewManager(store)}
	saved, err := p.SaveProvider(SaveProviderInput{ID: "reused", DisplayName: "new", Endpoint: "https://example.invalid"})
	if err != nil || saved.HasCredential {
		t.Fatal("a new provider must start without credentials")
	}
}

type rejectingProviderStore struct {
	storage.Store
	repo *rejectingProviderRepo
}

func (s rejectingProviderStore) Providers() storage.ProviderRepository { return s.repo }

type rejectingProviderRepo struct {
	storage.ProviderRepository
	staged string
}

func (r *rejectingProviderRepo) Upsert(_ context.Context, rec storage.ProviderRecord) error {
	r.staged = rec.CredentialRef
	return apperr.New(apperr.CodeStorageUnavailable, "storage.provider_upsert_failed")
}

func TestFailedProviderRotationKeepsPreviousKey(t *testing.T) {
	ctx := t.Context()
	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	creds := provider.NewMemoryCredentialStore()
	p := &Providers{store: store, creds: creds, runs: agent.NewManager(store)}
	input := SaveProviderInput{DisplayName: "demo", Endpoint: "https://old.invalid/v1", APIKey: rand.Text()}
	saved, err := p.SaveProvider(input)
	if err != nil {
		t.Fatal(err)
	}
	prev, err := store.Providers().Get(ctx, saved.ID)
	if err != nil {
		t.Fatal(err)
	}
	failed := &rejectingProviderRepo{ProviderRepository: store.Providers()}
	p.store = rejectingProviderStore{store, failed}
	for _, endpoint := range []string{input.Endpoint, "https://new.invalid/v1"} {
		failed.staged = ""
		if _, err := p.SaveProvider(SaveProviderInput{ID: saved.ID, DisplayName: "demo", Endpoint: endpoint, APIKey: rand.Text()}); err == nil {
			t.Error("expected a metadata write error")
		}
		if failed.staged == "" || failed.staged == prev.CredentialRef {
			t.Error("replacement was not isolated")
		}
		if has, err := creds.Has(ctx, failed.staged); err != nil || has {
			t.Error("staged credential left behind")
		}
		if key, err := creds.Get(ctx, prev.CredentialRef); err != nil || key != input.APIKey {
			t.Error("previous credential changed")
		}
	}
}
