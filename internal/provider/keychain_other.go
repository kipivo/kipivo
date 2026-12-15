//go:build !darwin

package provider

import "strings"

// NewOSCredentialStore falls back to an in-memory store when no data directory
// is provided on platforms without a native Keychain backend yet.
func NewOSCredentialStore(_ string) CredentialStore {
	return NewMemoryCredentialStore()
}

// CredentialStoreFactory selects the encrypted local file vault when a data
// directory is available, or an in-memory store for ephemeral test contexts.
func CredentialStoreFactory(root string) func(string) CredentialStore {
	if strings.TrimSpace(root) == "" {
		return NewOSCredentialStore
	}
	return func(service string) CredentialStore {
		return NewFileCredentialStore(root, service)
	}
}
