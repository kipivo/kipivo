//go:build darwin

package provider

import (
	"context"
	"strings"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/storage"
)

// KeychainCredentialStore persists secrets in the macOS default Keychain via
// Security.framework so raw secrets never enter SQLite or subprocess argv.
type KeychainCredentialStore struct {
	service string
}

var _ CredentialStore = (*KeychainCredentialStore)(nil)

// NewOSCredentialStore constructs the platform credential store scoped to service.
func NewOSCredentialStore(service string) CredentialStore {
	if strings.TrimSpace(service) == "" {
		service = storage.DesktopIdentifier
	}
	return &KeychainCredentialStore{service: service}
}

func (k *KeychainCredentialStore) load(ctx context.Context) (*keychainAPI, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	api, err := loadKeychainAPI()
	if err != nil {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_open_failed")
	}
	return api, nil
}

func (k *KeychainCredentialStore) Put(ctx context.Context, ref string, secret string) error {
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.TrimSpace(secret) == "" {
		return apperr.New(apperr.CodeInvalidCredentials, "provider.invalid_credential_ref")
	}
	api, err := k.load(ctx)
	if err != nil {
		return err
	}
	return api.put(0, k.service, ref, secret)
}

func (k *KeychainCredentialStore) Get(ctx context.Context, ref string) (string, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	api, err := k.load(ctx)
	if err != nil {
		return "", err
	}
	return api.get(0, k.service, ref)
}

func (k *KeychainCredentialStore) Delete(ctx context.Context, ref string) error {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return nil
	}
	api, err := k.load(ctx)
	if err != nil {
		return err
	}
	return api.deleteItem(0, k.service, ref)
}

func (k *KeychainCredentialStore) Has(ctx context.Context, ref string) (bool, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return false, nil
	}
	api, err := k.load(ctx)
	if err != nil {
		return false, err
	}
	return api.has(0, k.service, ref)
}
