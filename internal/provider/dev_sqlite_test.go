package provider

import (
	"bytes"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"kipivo.local/kipivo/internal/apperr"
)

func openTestDevDB(t *testing.T, root string) *DevCredentialDB {
	t.Helper()
	db, err := OpenDevCredentialDB(t.Context(), root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestDevSQLiteMigratesOnce(t *testing.T) {
	root := filepath.Join(t.TempDir(), "space #?", "dev")
	ctx := t.Context()
	secrets := map[string]string{"account": rand.Text(), "provider.one": rand.Text(), "provider.two": rand.Text()}
	for service, value := range secrets {
		if err := NewFileCredentialStore(root, service).Put(ctx, "same", value); err != nil {
			t.Fatal(err)
		}
	}
	legacyPath := filepath.Join(root, vaultDirName, vaultDataFile)
	legacy, err := os.ReadFile(legacyPath)
	if err != nil {
		t.Fatal(err)
	}
	db := openTestDevDB(t, root)
	if _, err := os.Stat(legacyPath); !os.IsNotExist(err) {
		t.Fatal("old vault not retired")
	}
	for service, value := range secrets {
		if got, err := db.Store(service).Get(ctx, "same"); err != nil || got != value {
			t.Fatal("lost or mixed credential", service)
		}
	}
	update := rand.Text()
	if err := db.Store("account").Delete(ctx, "same"); err != nil {
		t.Fatal(err)
	}
	if err := db.Store("provider.one").Put(ctx, "same", update); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(root, vaultDirName, devDBName))
	if err != nil || !bytes.HasPrefix(raw, []byte("SQLite format 3\x00")) || bytes.Contains(raw, []byte(update)) {
		t.Fatal("expected a SQLite database containing only encrypted values")
	}
	for _, secret := range secrets {
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatal("plaintext found in development database")
		}
	}
	// Even if an old file reappears after a crash or restore, it must not
	// revive a signed-out session or overwrite a newer provider key.
	if err := os.WriteFile(legacyPath, legacy, 0600); err != nil {
		t.Fatal(err)
	}
	reopened := openTestDevDB(t, root)
	if has, err := reopened.Store("account").Has(ctx, "same"); err != nil || has {
		t.Fatal("restored signed-out account")
	}
	if got, err := reopened.Store("provider.one").Get(ctx, "same"); err != nil || got != update {
		t.Fatal("replayed obsolete key")
	}
}

func TestDevSQLiteKeepsFailedMigrationRecoverable(t *testing.T) {
	root := filepath.Join(t.TempDir(), "dev")
	ctx := t.Context()
	original := rand.Text()
	if err := NewFileCredentialStore(root, "account").Put(ctx, "session", original); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(root, vaultDirName, vaultDataFile)
	data, err := os.ReadFile(old)
	if err != nil {
		t.Fatal(err)
	}
	broken := []byte("broken")
	if err := os.WriteFile(old, broken, 0600); err != nil {
		t.Fatal(err)
	}
	if db, err := OpenDevCredentialDB(ctx, root); err == nil {
		db.Close()
		t.Fatal("accepted corrupt source")
	}
	if got, err := os.ReadFile(old); err != nil || !bytes.Equal(got, broken) {
		t.Fatal("failed migration modified source")
	}
	if err := os.WriteFile(old, data, 0600); err != nil {
		t.Fatal(err)
	}
	db := openTestDevDB(t, root)
	if got, err := db.Store("account").Get(ctx, "session"); err != nil || got != original {
		t.Fatal("could not retry migration")
	}
}

func TestDevSQLiteValidatesFiles(t *testing.T) {
	for _, name := range []string{"missing key", "symlink", "permissions", "new schema"} {
		t.Run(name, func(t *testing.T) {
			root := filepath.Join(t.TempDir(), "dev")
			db := openTestDevDB(t, root)
			if name == "new schema" {
				if _, err := db.db.Exec("PRAGMA user_version=100"); err != nil {
					t.Fatal(err)
				}
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(root, vaultDirName, devDBName)
			key := filepath.Join(root, vaultDirName, vaultKeyFile)
			switch name {
			case "missing key":
				if err := os.Remove(key); err != nil {
					t.Fatal(err)
				}
			case "symlink":
				if err := os.Symlink(key, path+"-journal"); err != nil {
					t.Fatal(err)
				}
			case "permissions":
				if err := os.Chmod(path, 0644); err != nil {
					t.Fatal(err)
				}
			}
			if got, err := OpenDevCredentialDB(t.Context(), root); err == nil {
				got.Close()
				t.Fatal("unsafe credential store opened")
			}
			if name == "missing key" {
				if _, err := os.Stat(key); !os.IsNotExist(err) {
					t.Fatal("lost key silently replaced")
				}
			}
		})
	}
}

func TestDevSQLiteAuthenticatesCredentialNamespace(t *testing.T) {
	db := openTestDevDB(t, filepath.Join(t.TempDir(), "dev"))
	ctx := t.Context()
	if err := db.Store("one").Put(ctx, "ref", rand.Text()); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec("UPDATE credentials SET service='two'"); err != nil {
		t.Fatal(err)
	}
	has, err := db.Store("two").Has(ctx, "ref")
	if failure, ok := errors.AsType[*apperr.Error](err); has || !ok || failure.Code != apperr.CodeStorageUnavailable {
		t.Fatal("moved ciphertext must fail authentication, not appear missing")
	}
}
