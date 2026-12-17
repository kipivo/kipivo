package workspace_test

import (
	"context"
	"testing"

	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/tools"
	"kipivo.local/kipivo/internal/workspace"
)

type cancellingVault struct {
	provider.CredentialStore
	cancel context.CancelFunc
	staged string
}

func (s *cancellingVault) Put(ctx context.Context, ref, key string) error {
	if err := s.CredentialStore.Put(ctx, ref, key); err != nil {
		return err
	}
	s.staged = ref
	s.cancel()
	return nil
}

func (s *cancellingVault) Delete(ctx context.Context, ref string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return s.CredentialStore.Delete(ctx, ref)
}

func TestSearchRotationRollsBackAfterCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	vault := &cancellingVault{CredentialStore: provider.NewMemoryCredentialStore(), cancel: cancel}
	cfg := testConfig()
	cfg.SearchKeys = vault
	rt, err := workspace.Open(t.Context(), t.TempDir(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer rt.Close()
	_, err = rt.Search.Save(ctx, workspace.SaveSearchSettingsInput{Primary: tools.Brave, Fallback: "none", BraveKey: "fixture"})
	if err == nil || vault.staged == "" {
		t.Fatal("did not cancel between staging and activation")
	}
	if has, err := vault.Has(t.Context(), vault.staged); err != nil || has {
		t.Error("cancellation left an unreferenced key", err)
	}
	if v, err := rt.Search.Settings(t.Context()); err != nil || v.HasBraveKey || v.Primary != tools.DuckDuckGo {
		t.Error("cancelled settings were published", err)
	}
}
