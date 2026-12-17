package provider_test

import (
	"context"
	"errors"
	"testing"

	"kipivo.local/kipivo/internal/provider"
)

type rotationVault struct {
	provider.CredentialStore
	failedDelete string
	loseResponse bool
	lastWrite    string
}

func (v *rotationVault) Put(ctx context.Context, ref, key string) error {
	if err := v.CredentialStore.Put(ctx, ref, key); err != nil {
		return err
	}
	v.lastWrite = ref
	if v.loseResponse {
		return errors.New("lost response")
	}
	return nil
}

func (v *rotationVault) Delete(ctx context.Context, ref string) error {
	if v.failedDelete == ref {
		return errors.New("cannot remove")
	}
	return v.CredentialStore.Delete(ctx, ref)
}

func TestCredentialRotationSurvivesCleanupFailure(t *testing.T) {
	ctx := t.Context()
	vault := &rotationVault{CredentialStore: provider.NewMemoryCredentialStore(), failedDelete: "test/one"}
	for _, ref := range []string{"test/one", "test/two"} {
		if err := vault.Put(ctx, ref, "before"); err != nil {
			t.Fatal(err)
		}
	}
	rotation := provider.NewCredentialRotation(vault)
	replacement, err := rotation.Replace(ctx, "test", "test/one", "after")
	if err != nil || replacement == "test/one" {
		t.Fatal("new value changed the active reference", err)
	}
	if removed, err := rotation.Replace(ctx, "test", "test/two", ""); err != nil || removed != "" {
		t.Fatal("did not stage removal", err)
	}
	if got, err := vault.Get(ctx, "test/one"); err != nil || got != "before" {
		t.Fatal("old key was unavailable before commit", err)
	}
	if err := rotation.Commit(ctx); err == nil {
		t.Fatal("did not report retirement failure")
	}
	if err := rotation.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if got, err := vault.Get(ctx, replacement); err != nil || got != "after" {
		t.Fatal("lost published credential", err)
	}
	if ok, err := vault.Has(ctx, "test/two"); err != nil || ok {
		t.Fatal("skipped remaining cleanup after first failure", err)
	}
}

func TestCredentialRotationRevertsUnacknowledgedWrite(t *testing.T) {
	ctx := t.Context()
	vault := &rotationVault{CredentialStore: provider.NewMemoryCredentialStore(), loseResponse: true}
	rotation := provider.NewCredentialRotation(vault)
	if _, err := rotation.Replace(ctx, "test", "", "fixture"); err == nil || vault.lastWrite == "" {
		t.Fatal("expected a failure after writing")
	}
	if err := rotation.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if ok, err := vault.Has(ctx, vault.lastWrite); err != nil || ok {
		t.Fatal("unacknowledged credential retained", err)
	}
}
