//go:build darwin

package provider

import (
	"context"
	"errors"
	"strings"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

// KeychainCredentialStore persists secrets in the macOS default Keychain via
// Security.framework so raw secrets never enter SQLite or subprocess argv.
// When the login keychain is locked (-25293 / -25308) and an encrypted local
// fallback vault is configured, it falls back cleanly to AES-256-GCM storage.
type KeychainCredentialStore struct {
	service  string
	fallback *FileCredentialStore
}

var _ CredentialStore = (*KeychainCredentialStore)(nil)

// NewOSCredentialStore constructs the platform credential store scoped to service.
func NewOSCredentialStore(service string) CredentialStore {
	return newOSCredentialStoreWithFallback("", service)
}

func newOSCredentialStoreWithFallback(root, service string) *KeychainCredentialStore {
	if strings.TrimSpace(service) == "" {
		service = storage.DesktopIdentifier
	}
	var fb *FileCredentialStore
	if strings.TrimSpace(root) != "" {
		fb = NewFileCredentialStore(root, service)
	}
	return &KeychainCredentialStore{service: service, fallback: fb}
}

func isKeychainLockedErr(err error) bool {
	var ae *apperr.Error
	return errors.As(err, &ae) && ae.DisplayKey == "provider.keychain_locked"
}

func isMissingCredentialErr(err error) bool {
	var ae *apperr.Error
	return errors.As(err, &ae) && ae.Code == apperr.CodeInvalidCredentials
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
	err = api.put(0, k.service, ref, secret)
	if err == nil {
		if k.fallback != nil {
			_ = k.fallback.Delete(ctx, ref)
		}
		return nil
	}
	if k.fallback != nil && isKeychainLockedErr(err) {
		return k.fallback.Put(ctx, ref, secret)
	}
	return err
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
	secret, err := api.get(0, k.service, ref)
	if err == nil {
		return secret, nil
	}
	if k.fallback != nil && (isMissingCredentialErr(err) || isKeychainLockedErr(err)) {
		if fbSecret, fbErr := k.fallback.Get(ctx, ref); fbErr == nil {
			return fbSecret, nil
		}
	}
	return "", err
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
	primaryErr := api.deleteItem(0, k.service, ref)
	if k.fallback != nil {
		hadFallback, _ := k.fallback.Has(ctx, ref)
		fbErr := k.fallback.Delete(ctx, ref)
		if primaryErr == nil {
			return fbErr
		}
		if isKeychainLockedErr(primaryErr) && hadFallback && fbErr == nil {
			return nil
		}
	}
	return primaryErr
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
	has, err := api.has(0, k.service, ref)
	if err == nil && has {
		return true, nil
	}
	if k.fallback != nil && (err == nil || isKeychainLockedErr(err)) {
		if fbHas, fbErr := k.fallback.Has(ctx, ref); fbErr == nil && fbHas {
			return true, nil
		}
	}
	return has, err
}
