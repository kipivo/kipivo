package provider

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestFileCredentialStoreRoundTripAndEncryption(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()

	acctStore := NewFileCredentialStore(root, "com.kipivo.desktop.account")
	provStore := NewFileCredentialStore(root, "com.kipivo.desktop.provider.alice")

	if has, err := acctStore.Has(ctx, "session"); err != nil || has {
		t.Fatalf("expected missing session initially, got has=%v err=%v", has, err)
	}

	const secret = "sk-very-secret-token-value-12345"
	if err := acctStore.Put(ctx, "session", secret); err != nil {
		t.Fatalf("Put account secret: %v", err)
	}
	if err := provStore.Put(ctx, "openai", "sk-provider-999"); err != nil {
		t.Fatalf("Put provider secret: %v", err)
	}

	// Verify ciphertext file does not contain plaintext secret.
	raw, err := os.ReadFile(filepath.Join(root, vaultDirName, vaultDataFile))
	if err != nil {
		t.Fatalf("read vault file: %v", err)
	}
	if bytes.Contains(raw, []byte(secret)) || bytes.Contains(raw, []byte("sk-provider-999")) {
		t.Fatal("vault file leaked plaintext secret")
	}

	// Reopen fresh instances to verify persistence and service isolation.
	acctReopen := NewFileCredentialStore(root, "com.kipivo.desktop.account")
	got, err := acctReopen.Get(ctx, "session")
	if err != nil || got != secret {
		t.Fatalf("Get account secret = (%q, %v), want %q", got, err, secret)
	}
	if has, err := acctReopen.Has(ctx, "openai"); err != nil || has {
		t.Fatalf("expected service isolation, got has=%v err=%v", has, err)
	}

	if err := acctReopen.Delete(ctx, "session"); err != nil {
		t.Fatalf("Delete account secret: %v", err)
	}
	if has, err := acctReopen.Has(ctx, "session"); err != nil || has {
		t.Fatalf("expected deleted secret gone, got has=%v err=%v", has, err)
	}
	// Provider entry remains intact.
	gotProv, err := NewFileCredentialStore(root, "com.kipivo.desktop.provider.alice").Get(ctx, "openai")
	if err != nil || gotProv != "sk-provider-999" {
		t.Fatalf("provider secret affected by account delete: (%q, %v)", gotProv, err)
	}
}

func TestFileCredentialStoreRejectsLoosePermissions(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	vaultDir := filepath.Join(root, vaultDirName)
	if err := os.MkdirAll(vaultDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(vaultDir, 0o755); err != nil {
		t.Fatal(err)
	}
	store := NewFileCredentialStore(root, "com.kipivo.desktop.account")
	if err := store.Put(ctx, "session", "secret"); err == nil {
		t.Fatal("expected Put to reject group/world-readable vault directory")
	}
}
