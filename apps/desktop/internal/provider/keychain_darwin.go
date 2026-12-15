//go:build darwin

package provider

import (
	"bytes"
	"context"
	"os/exec"
	"strings"

	"kipivo.local/desktop/internal/apperr"
)

// KeychainCredentialStore persists provider secrets in the macOS Keychain
// using the system `security` CLI so raw API keys never enter SQLite.
type KeychainCredentialStore struct {
	service string
}

var _ CredentialStore = (*KeychainCredentialStore)(nil)

// NewOSCredentialStore constructs the platform credential store scoped to service.
func NewOSCredentialStore(service string) CredentialStore {
	if strings.TrimSpace(service) == "" {
		service = "dev.kipivo.next"
	}
	return &KeychainCredentialStore{service: service}
}

func (k *KeychainCredentialStore) Put(ctx context.Context, ref string, secret string) error {
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.TrimSpace(secret) == "" {
		return apperr.New(apperr.CodeInvalidCredentials, "provider.invalid_credential_ref")
	}
	cmd := exec.CommandContext(ctx, "security", "add-generic-password", "-U", "-s", k.service, "-a", ref, "-w", secret)
	if err := cmd.Run(); err != nil {
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	return nil
}

func (k *KeychainCredentialStore) Get(ctx context.Context, ref string) (string, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	var out bytes.Buffer
	cmd := exec.CommandContext(ctx, "security", "find-generic-password", "-s", k.service, "-a", ref, "-w")
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	secret := strings.TrimRight(out.String(), "\r\n")
	if secret == "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	return secret, nil
}

func (k *KeychainCredentialStore) Delete(ctx context.Context, ref string) error {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return nil
	}
	cmd := exec.CommandContext(ctx, "security", "delete-generic-password", "-s", k.service, "-a", ref)
	_ = cmd.Run()
	return nil
}

func (k *KeychainCredentialStore) Has(ctx context.Context, ref string) (bool, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return false, nil
	}
	cmd := exec.CommandContext(ctx, "security", "find-generic-password", "-s", k.service, "-a", ref)
	if err := cmd.Run(); err != nil {
		return false, nil
	}
	return true, nil
}
