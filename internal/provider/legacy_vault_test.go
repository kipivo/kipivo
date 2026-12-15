package provider

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
)

type refusedWrites struct{ CredentialStore }

func (refusedWrites) Put(context.Context, string, string) error {
	return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_locked")
}
func (refusedWrites) Delete(context.Context, string) error {
	return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_locked")
}

func TestLegacyCredentialsRequireReplacement(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	const service = "com.kipivo.desktop.account"
	legacy := NewFileCredentialStore(root, service)
	other := NewFileCredentialStore(root, "com.kipivo.desktop.provider.fixture")
	primary := NewMemoryCredentialStore()
	for _, s := range []CredentialStore{legacy, other} {
		if err := s.Put(ctx, "ref", "legacy"); err != nil {
			t.Fatal(err)
		}
	}
	guarded := guardLegacyVault(root, service, primary)
	if value, err := guarded.Get(ctx, "ref"); err == nil || value != "" {
		t.Fatal("file-only credential replayed")
	}
	if err := primary.Put(ctx, "ref", "stale"); err != nil {
		t.Fatal(err)
	}
	locked := guardLegacyVault(root, service, refusedWrites{primary})
	if locked.Put(ctx, "ref", "replacement") == nil || locked.Delete(ctx, "ref") == nil {
		t.Fatal("reported success while locked")
	}
	reopened := guardLegacyVault(root, service, primary)
	if has, err := reopened.Has(ctx, "ref"); err != nil || has {
		t.Fatal("stale primary shown as available")
	}
	if value, err := reopened.Get(ctx, "ref"); err == nil || value != "" {
		t.Fatal("ambiguous credential replayed")
	}
	if err := reopened.Put(ctx, "ref", "replacement"); err != nil {
		t.Fatal(err)
	}
	if v, err := guardLegacyVault(root, service, primary).Get(ctx, "ref"); err != nil || v != "replacement" {
		t.Fatal("replacement did not persist")
	}
	if has, err := legacy.Has(ctx, "ref"); err != nil || has {
		t.Fatal("legacy entry retained")
	}
	if has, err := other.Has(ctx, "ref"); err != nil || !has {
		t.Fatal("unrelated credential removed")
	}
	if err := guardLegacyVault(root, other.service, NewMemoryCredentialStore()).Delete(ctx, "ref"); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{vaultKeyFile, vaultDataFile} {
		if _, err := os.Stat(filepath.Join(root, vaultDirName, name)); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("empty vault left behind")
		}
	}
}

func TestLegacyVaultMissingKeyBlocksStaleReads(t *testing.T) {
	root := t.TempDir()
	ctx := t.Context()
	legacy := NewFileCredentialStore(root, "test")
	if err := legacy.Put(ctx, "ref", "legacy"); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, vaultDirName, vaultKeyFile)); err != nil {
		t.Fatal(err)
	}
	primary := NewMemoryCredentialStore()
	if err := primary.Put(ctx, "ref", "stale"); err != nil {
		t.Fatal(err)
	}
	guarded := guardLegacyVault(root, "test", primary)
	if val, err := guarded.Get(ctx, "ref"); val != "" || err == nil {
		t.Fatal("stale credential returned")
	}
}

func TestDamagedLegacyVaultAllowsScopedRecovery(t *testing.T) {
	for _, damaged := range []string{vaultKeyFile, vaultDataFile} {
		t.Run(damaged, func(t *testing.T) {
			root := t.TempDir()
			ctx := t.Context()
			legacy := NewFileCredentialStore(root, "first")
			if err := legacy.Put(ctx, "session", "old"); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(legacy.dir, damaged)
			if damaged == vaultKeyFile {
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
			} else if err := os.WriteFile(path, []byte("damaged"), 0600); err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(filepath.Join(legacy.dir, vaultDataFile))
			if err != nil {
				t.Fatal(err)
			}
			primary := NewMemoryCredentialStore()
			for _, ref := range []string{"session", "other"} {
				if err := primary.Put(ctx, ref, "stale"); err != nil {
					t.Fatal(err)
				}
			}
			open := func() CredentialStore { return guardLegacyVault(root, "first", primary) }
			requiresReplacement := func(s CredentialStore, ref string) {
				t.Helper()
				if has, err := s.Has(ctx, ref); err != nil || has {
					t.Fatal("replacement form unavailable")
				}
				value, err := s.Get(ctx, ref)
				if failure, ok := errors.AsType[*apperr.Error](err); value != "" || !ok || failure.DisplayKey != "provider.credential_reentry_required" {
					t.Fatal("ambiguous credential did not require re-entry")
				}
			}
			requiresReplacement(open(), "session")
			if err := guardLegacyVault(root, "first", refusedWrites{primary}).Put(ctx, "session", "replacement"); err == nil {
				t.Fatal("primary refusal ignored")
			}
			requiresReplacement(open(), "session")
			if err := open().Put(ctx, "session", "replacement"); err != nil {
				t.Fatal(err)
			}
			if value, err := open().Get(ctx, "session"); err != nil || value != "replacement" {
				t.Fatal("fresh credential unavailable after restart")
			}
			if has, err := open().Has(ctx, "session"); err != nil || !has {
				t.Fatal("replacement is hidden")
			}
			requiresReplacement(open(), "other")
			requiresReplacement(guardLegacyVault(root, "second", primary), "session")
			if err := open().Delete(ctx, "session"); err != nil {
				t.Fatal(err)
			}
			if has, err := open().Has(ctx, "session"); err != nil || has {
				t.Fatal("signed-out credential still present")
			}
			if value, err := open().Get(ctx, "session"); value != "" || err == nil {
				t.Fatal("signed-out credential replayed")
			}
			if got, err := os.ReadFile(filepath.Join(legacy.dir, vaultDataFile)); err != nil || !bytes.Equal(got, data) {
				t.Fatal("recovery destroyed other legacy data")
			}
		})
	}
}

func TestLegacyVaultRejectsUnsafePathsBeforeReplacement(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	legacy := NewFileCredentialStore(root, "test")
	if err := legacy.Put(ctx, "ref", "legacy"); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(legacy.dir, vaultKeyFile)); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(legacy.dir, vaultDataFile), 0644); err != nil {
		t.Fatal(err)
	}
	primary := NewMemoryCredentialStore()
	guard := guardLegacyVault(root, "test", primary)
	if err := guard.Put(ctx, "ref", "replacement"); err == nil {
		t.Fatal("unsafe file treated as recoverable corruption")
	}
	if has, err := primary.Has(ctx, "ref"); err != nil || has {
		t.Fatal("primary modified despite unsafe permissions")
	}
}
