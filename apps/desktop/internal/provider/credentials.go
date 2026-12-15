package provider

import (
	"context"
	"sync"

	"kipivo.local/desktop/internal/apperr"
)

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
