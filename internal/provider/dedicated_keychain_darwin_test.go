//go:build darwin

package provider

import (
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"unsafe"

	"github.com/ebitengine/purego"

	"kipivo.local/kipivo/internal/apperr"
)

func TestDedicatedKeychainSelection(t *testing.T) {
	root := t.TempDir()
	if _, ok := CredentialStoreFactory(root)("test").(*KeychainCredentialStore); !ok {
		t.Fatal("a fresh installation should retain its original backend")
	}
	dir := filepath.Join(root, "credentials")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	factory := CredentialStoreFactory(root)
	ctx := t.Context()
	for _, scope := range []string{"account", "provider.owner"} {
		s, ok := factory("com.kipivo.desktop.fixture." + scope).(*dedicatedKeychain)
		if !ok || s.path != filepath.Join(dir, dedicatedFilename) {
			t.Fatal("missing file switched backends")
		}
		check := func(err error) {
			t.Helper()
			var failure *apperr.Error
			if !errors.As(err, &failure) || failure.Code != apperr.CodeStorageUnavailable {
				t.Fatal("missing private file must fail closed")
			}
		}
		_, err := s.Get(ctx, "ref")
		check(err)
		check(s.Put(ctx, "ref", "test"))
		_, err = s.Has(ctx, "ref")
		check(err)
		check(s.Delete(ctx, "ref"))
	}
	if err := os.Symlink(filepath.Join(root, "other"), filepath.Join(dir, dedicatedFilename)); err != nil {
		t.Fatal(err)
	}
	if _, err := factory("test").Has(ctx, "ref"); err == nil {
		t.Fatal("followed a symlink")
	}
	if err := os.Rename(dir, dir+".moved"); err != nil {
		t.Fatal(err)
	}
	if _, ok := factory("test").(*dedicatedKeychain); !ok {
		t.Fatal("backend changed mid-session")
	}
}

func TestKeychainAPIErrorMapping(t *testing.T) {
	for _, tc := range []struct {
		name     string
		status   int32
		wantCode apperr.Code
		wantKey  string
	}{
		{"missing item", errSecItemNotFound, apperr.CodeInvalidCredentials, "provider.missing_credentials"},
		{"access denied", -128, apperr.CodeStorageUnavailable, "provider.keychain_read_failed"},
		{"locked keychain", errSecAuthFailed, apperr.CodeStorageUnavailable, "provider.keychain_locked"},
		{"interaction not allowed", errSecInteractionNotAllowed, apperr.CodeStorageUnavailable, "provider.keychain_locked"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			api := &keychainAPI{
				find: func(_ uintptr, _ uint32, _ string, _ uint32, _ string, _ *uint32, _ *unsafe.Pointer, _ *uintptr) int32 {
					return tc.status
				},
			}
			_, err := api.get(0, "com.kipivo.desktop.test", "account/session/http://127.0.0.1:3001")
			var failure *apperr.Error
			if !errors.As(err, &failure) || failure.Code != tc.wantCode || failure.DisplayKey != tc.wantKey {
				t.Fatalf("status %d: expected %s/%s, got %v", tc.status, tc.wantCode, tc.wantKey, err)
			}
		})
	}
}

// Run explicitly on a logged-in Mac. Only the keychain created under t.TempDir
// is used, with a random in-memory password and a unique service namespace.
func TestDedicatedKeychainRoundTrip(t *testing.T) {
	if os.Getenv("KIPIVO_TEST_MAC_KEYCHAIN") != "1" {
		t.Skip("requires a local macOS Keychain session")
	}
	root := filepath.Join(t.TempDir(), "Application Support", "com.kipivo.desktop")
	dir := filepath.Join(root, "credentials")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	api, err := loadKeychainAPI()
	if err != nil {
		t.Fatal(err)
	}
	lib, err := purego.Dlopen("/System/Library/Frameworks/Security.framework/Security", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		t.Fatal(err)
	}
	defer purego.Dlclose(lib)
	var create func(string, uint32, string, bool, uintptr, *uintptr) int32
	var remove func(uintptr) int32
	purego.RegisterLibFunc(&create, lib, "SecKeychainCreate")
	purego.RegisterLibFunc(&remove, lib, "SecKeychainDelete")
	var kc uintptr
	password := rand.Text()
	if status := create(filepath.Join(dir, dedicatedFilename), uint32(len(password)), password, false, 0, &kc); status != 0 || kc == 0 {
		t.Fatalf("create test keychain: %d", status)
	}
	defer api.release(kc)
	defer func() {
		if status := remove(kc); status != 0 {
			t.Errorf("delete test keychain: %d", status)
		}
	}()
	factory := CredentialStoreFactory(root)
	if err := os.Chmod(filepath.Join(dir, dedicatedFilename), 0600); err != nil {
		t.Fatal(err)
	}
	service := "com.kipivo.desktop.fixture." + rand.Text()
	store, ok := factory(service).(*dedicatedKeychain)
	if !ok {
		t.Fatal("unexpected platform store")
	}
	other := factory(service + ".other")
	ctx := t.Context()
	// Use separate handles so an instance mutex cannot mask an insert race.
	start := make(chan struct{})
	writes := make(chan error, 8)
	for range cap(writes) {
		go func() {
			<-start
			writes <- factory(service).Put(ctx, "concurrent", rand.Text())
		}()
	}
	close(start)
	for range cap(writes) {
		if err := <-writes; err != nil {
			t.Error(err)
		}
	}
	if _, err := store.Get(ctx, "concurrent"); err != nil {
		t.Fatal(err)
	}
	ref := "provider/测试 1"
	for i := 0; i < 2; i++ {
		value := rand.Text() + " 🧪"
		if err := store.Put(ctx, ref, value); err != nil {
			t.Fatal(err)
		}
		if exists, err := store.Has(ctx, ref); err != nil || !exists {
			t.Fatal("missing entry")
		}
		if got, err := store.Get(ctx, ref); err != nil || got != value {
			t.Fatal("credential did not round trip")
		}
		if exists, err := other.Has(ctx, ref); err != nil || exists {
			t.Fatal("service isolation failed")
		}
	}
	for i := 0; i < 2; i++ {
		if err := store.Delete(ctx, ref); err != nil {
			t.Fatal(err)
		}
		if exists, err := store.Has(ctx, ref); err != nil || exists {
			t.Fatal("entry survived deletion")
		}
	}
}
