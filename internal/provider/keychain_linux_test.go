package provider

import (
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/godbus/dbus/v5"
	"kipivo.local/kipivo/internal/apperr"
)

func TestSecretServiceUnavailable(t *testing.T) {
	root := t.TempDir()
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path="+filepath.Join(root, "no-bus"))
	assertStoreUnavailable(t, root, "provider.keychain_not_ready")
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", "tcp:host=example.invalid")
	assertStoreUnavailable(t, root, "provider.keychain_open_failed")
}

func assertStoreUnavailable(t *testing.T, root, expected string) {
	t.Helper()
	ctx := t.Context()
	store := CredentialStoreFactory(root)("com.kipivo.desktop.fixture." + rand.Text())
	check := func(err error) {
		t.Helper()
		if failure, ok := errors.AsType[*apperr.Error](err); !ok || failure.Code != apperr.CodeStorageUnavailable || failure.DisplayKey != expected {
			t.Fatalf("expected %s, got %v", expected, err)
		}
	}
	check(store.Put(ctx, "ref", "fixture"))
	_, err := store.Get(ctx, "ref")
	check(err)
	_, err = store.Has(ctx, "ref")
	check(err)
	check(store.Delete(ctx, "ref"))
	if _, err := os.Stat(filepath.Join(root, vaultDirName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("created fallback vault")
	}
}

func TestSecretServiceLocked(t *testing.T) {
	if os.Getenv("KIPIVO_TEST_SECRET_SERVICE") != "locked" {
		t.Skip("requires an isolated locked Secret Service")
	}
	assertStoreUnavailable(t, t.TempDir(), "provider.keychain_locked")
}

func TestSecretServiceRoundTrip(t *testing.T) {
	if os.Getenv("KIPIVO_TEST_SECRET_SERVICE") != "unlocked" {
		t.Skip("requires an isolated unlocked Secret Service")
	}
	root := t.TempDir()
	service := "com.kipivo.desktop.fixture." + rand.Text()
	factory := CredentialStoreFactory(root)
	store := factory(service)
	ctx := t.Context()
	defer store.Delete(ctx, "ref")
	for _, value := range []string{"first", "replacement"} {
		if err := store.Put(ctx, "ref", value); err != nil {
			t.Fatal(err)
		}
		if has, err := store.Has(ctx, "ref"); err != nil || !has {
			t.Fatalf("missing entry: %v", err)
		}
		if got, err := factory(service).Get(ctx, "ref"); err != nil || got != value {
			t.Fatalf("read failed: %v", err)
		}
		if has, err := factory(service+".other").Has(ctx, "ref"); err != nil || has {
			t.Fatalf("unexpected entry for other service: %v", err)
		}
	}
	for range 2 {
		if err := store.Delete(ctx, "ref"); err != nil {
			t.Fatal(err)
		}
	}
	if has, err := store.Has(ctx, "ref"); err != nil || has {
		t.Fatalf("delete failed: %v", err)
	}
	if _, err := store.Get(ctx, "ref"); err == nil {
		t.Fatal("deleted secret returned")
	}
	if _, err := os.Stat(filepath.Join(root, vaultDirName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("created fallback vault")
	}
}

func TestSecretServiceActivationErrors(t *testing.T) {
	for _, tc := range []struct{ name, key string }{
		{"ServiceUnknown", "provider.keychain_not_ready"},
		{"NameHasNoOwner", "provider.keychain_not_ready"},
		{"NoReply", "provider.keychain_not_ready"},
		{"AccessDenied", "provider.keychain_open_failed"},
		{"AuthFailed", "provider.keychain_open_failed"},
	} {
		err := secretServiceOpenError(dbus.Error{Name: "org.freedesktop.DBus.Error." + tc.name, Body: []any{"private failure"}})
		if err.Error() != "STORAGE_UNAVAILABLE: "+tc.key {
			t.Errorf("unexpected mapping for %s", tc.name)
		}
	}
}
