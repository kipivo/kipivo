//go:build darwin

package account

import (
	"os"
	"path/filepath"
	"testing"

	"kipivo.local/desktop/internal/provider"
)

func TestDefaultKeychainReadErrors(t *testing.T) {
	// Substitute security(1) so the test never queries the user's login keychain.
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	store := provider.CredentialStoreFactory(dir)("com.kipivo.desktop.test")
	client := NewClient(store, nil)
	for _, tc := range []struct {
		name, exit string
		missing    bool
	}{
		{"no saved item", "44", true},
		{"access denied", "1", false},
		{"other failure", "128", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := os.WriteFile(filepath.Join(dir, "security"), []byte("#!/bin/sh\nexit "+tc.exit+"\n"), 0700); err != nil {
				t.Fatal(err)
			}
			user, err := client.Session(t.Context(), DefaultBaseURL)
			if user != nil {
				t.Fatal("unexpected session")
			}
			if tc.missing {
				if err != nil {
					t.Fatal("missing credential should allow a clean first launch")
				}
			} else if err == nil || err.Error() != "STORAGE_UNAVAILABLE: account.session_read_failed" {
				t.Fatal("failed keychain access must offer recovery")
			}
		})
	}
}
