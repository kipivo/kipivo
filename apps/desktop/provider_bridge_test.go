package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/storage/sqlite"
	"kipivo.local/desktop/internal/tools"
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
