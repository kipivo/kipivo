//go:build darwin

package account

import (
	"context"
	"testing"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/provider"
)

type stubCredentialStore struct {
	getErr error
}

func (s stubCredentialStore) Put(context.Context, string, string) error { return nil }
func (s stubCredentialStore) Get(context.Context, string) (string, error) {
	return "", s.getErr
}
func (s stubCredentialStore) Delete(context.Context, string) error      { return nil }
func (s stubCredentialStore) Has(context.Context, string) (bool, error) { return false, nil }

var _ provider.CredentialStore = stubCredentialStore{}

func TestDefaultKeychainReadErrors(t *testing.T) {
	for _, tc := range []struct {
		name    string
		getErr  error
		missing bool
	}{
		{"no saved item", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials"), true},
		{"access denied", apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_read_failed"), false},
		{"open failure", apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_open_failed"), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := NewClient(stubCredentialStore{getErr: tc.getErr}, nil)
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
