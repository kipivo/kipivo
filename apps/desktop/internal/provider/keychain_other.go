//go:build !darwin

package provider

// NewOSCredentialStore falls back to an in-memory store on platforms without
// a native Keychain backend yet (never writes raw secrets to SQLite).
func NewOSCredentialStore(_ string) CredentialStore {
	return NewMemoryCredentialStore()
}
