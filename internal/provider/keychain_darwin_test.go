package provider

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"unsafe"

	"kipivo.local/kipivo/internal/apperr"
)

func isKeychainLockedErr(err error) bool {
	ae, ok := errors.AsType[*apperr.Error](err)
	return ok && ae.DisplayKey == "provider.keychain_locked"
}

func TestLockedKeychainNeverFallsBack(t *testing.T) {
	// Exercise the default backend without touching the user's Keychain.
	original := loadKeychainAPI
	t.Cleanup(func() { loadKeychainAPI = original })
	for _, status := range []int32{errSecInteractionNotAllowed, errSecAuthFailed} {
		api := &keychainAPI{
			find: func(uintptr, uint32, string, uint32, string, *uint32, *unsafe.Pointer, *uintptr) int32 { return status },
		}
		loadKeychainAPI = func() (*keychainAPI, error) { return api, nil }
		root := t.TempDir()
		for _, service := range []string{"com.kipivo.desktop.account", "com.kipivo.desktop.provider.fixture"} {
			store := CredentialStoreFactory(root)(service)
			ctx := t.Context()
			check := func(err error) {
				t.Helper()
				if !isKeychainLockedErr(err) {
					t.Fatalf("locked status %d was masked: %v", status, err)
				}
			}
			check(store.Put(ctx, "ref", "fixture"))
			_, err := store.Get(ctx, "ref")
			check(err)
			_, err = store.Has(ctx, "ref")
			check(err)
			check(store.Delete(ctx, "ref"))
		}
		if _, err := os.Lstat(filepath.Join(root, vaultDirName)); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("created fallback vault")
		}
	}
}

func TestKeychainDeleteRefusalIsReported(t *testing.T) {
	api := &keychainAPI{
		find: func(_ uintptr, _ uint32, _ string, _ uint32, _ string, _ *uint32, _ *unsafe.Pointer, item *uintptr) int32 {
			*item = 1
			return 0
		},
		remove:  func(uintptr) int32 { return errSecInteractionNotAllowed },
		release: func(uintptr) {},
	}
	if !isKeychainLockedErr(api.deleteItem(0, "test", "ref")) {
		t.Fatal("expected a locked keychain error")
	}
}
