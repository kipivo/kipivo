//go:build !darwin && !linux

package provider

// Platforms without a native credential backend keep credentials in memory.
// Do not silently create a vault alongside its own decryption key.
func NewOSCredentialStore(_ string) CredentialStore {
	return NewMemoryCredentialStore()
}

func CredentialStoreFactory(_ string) func(string) CredentialStore {
	return NewOSCredentialStore
}
