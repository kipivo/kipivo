package provider

import (
	"context"
	"errors"
	"strings"
	"sync"

	"kipivo.local/kipivo/internal/apperr"
)

// ReadAPIKey normalizes credential errors before discovery and generation.
// Only stable error codes and display keys may leave the credential store.
func ReadAPIKey(ctx context.Context, store CredentialStore, ref string) (string, *apperr.Error) {
	if store == nil || ref == "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	key, err := store.Get(ctx, ref)
	if err != nil {
		if ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return "", mapRequestError(ctx, err).Err
		}
		if failure, ok := errors.AsType[*apperr.Error](err); ok &&
			(failure.Code == apperr.CodeStorageUnavailable || failure.Code == apperr.CodeInvalidCredentials) {
			return "", apperr.New(failure.Code, failure.DisplayKey)
		}
		return "", apperr.New(apperr.CodeStorageUnavailable, "provider.credential_read_failed")
	}
	if strings.TrimSpace(key) == "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	return key, nil
}

// MemoryCredentialStore is a thread-safe in-memory CredentialStore for tests.
type MemoryCredentialStore struct {
	mu      sync.RWMutex
	secrets map[string]string
}

var _ CredentialStore = (*MemoryCredentialStore)(nil)

// NewMemoryCredentialStore creates an empty in-memory credential store.
func NewMemoryCredentialStore() *MemoryCredentialStore {
	return &MemoryCredentialStore{secrets: make(map[string]string)}
}

func (s *MemoryCredentialStore) Put(_ context.Context, ref string, secret string) error {
	if ref == "" || secret == "" {
		return apperr.New(apperr.CodeInvalidCredentials, "provider.invalid_credential_ref")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.secrets[ref] = secret
	return nil
}

func (s *MemoryCredentialStore) Get(_ context.Context, ref string) (string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	secret, ok := s.secrets[ref]
	if !ok || secret == "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	return secret, nil
}

func (s *MemoryCredentialStore) Delete(_ context.Context, ref string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.secrets, ref)
	return nil
}

func (s *MemoryCredentialStore) Has(_ context.Context, ref string) (bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	secret, ok := s.secrets[ref]
	return ok && secret != "", nil
}
