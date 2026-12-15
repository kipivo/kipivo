package provider

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

const (
	vaultDirName  = "vault"
	vaultKeyFile  = ".vault.key"
	vaultDataFile = "credentials.enc"
	vaultKeyBytes = 32
)

var (
	errDamagedVault = errors.New("damaged credential vault")
	vaultLocksMu    sync.Mutex
	vaultLocks      = make(map[string]*sync.Mutex)
)

// Distinguish a lost key or invalid ciphertext from a temporary I/O error.
func damagedVaultError() error {
	failure := apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_read_failed")
	failure.Cause = errDamagedVault
	return failure
}

func lockForVault(dir string) *sync.Mutex {
	vaultLocksMu.Lock()
	defer vaultLocksMu.Unlock()
	mu, ok := vaultLocks[dir]
	if !ok {
		mu = &sync.Mutex{}
		vaultLocks[dir] = mu
	}
	return mu
}

// FileCredentialStore persists secrets in an AES-256-GCM encrypted file under
// <root>/vault/ with 0700/0600 permissions. The key lives alongside the data.
// Used for legacy cleanup, dev SQLite migration and tests. Never an OS fallback.
type FileCredentialStore struct {
	dir     string
	service string
}

var _ CredentialStore = (*FileCredentialStore)(nil)

// NewFileCredentialStore constructs an encrypted file-backed store scoped to service.
func NewFileCredentialStore(root, service string) *FileCredentialStore {
	if strings.TrimSpace(service) == "" {
		service = storage.DesktopIdentifier
	}
	return &FileCredentialStore{
		dir:     filepath.Join(root, vaultDirName),
		service: service,
	}
}

func (f *FileCredentialStore) Put(ctx context.Context, ref, secret string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.TrimSpace(secret) == "" {
		return apperr.New(apperr.CodeInvalidCredentials, "provider.invalid_credential_ref")
	}
	mu := lockForVault(f.dir)
	mu.Lock()
	defer mu.Unlock()

	if err := f.ensureDir(); err != nil {
		return err
	}
	key, err := f.loadOrCreateKey()
	if err != nil {
		return err
	}
	data, err := f.readMap(key)
	if err != nil {
		return err
	}
	if data[f.service] == nil {
		data[f.service] = make(map[string]string)
	}
	data[f.service][ref] = secret
	return f.writeMap(key, data)
}

func (f *FileCredentialStore) Get(ctx context.Context, ref string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	mu := lockForVault(f.dir)
	mu.Lock()
	defer mu.Unlock()

	key, exists, err := f.loadKeyIfPresent()
	if err != nil {
		return "", err
	}
	if !exists {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	data, err := f.readMap(key)
	if err != nil {
		return "", err
	}
	secret := data[f.service][ref]
	if secret == "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	return secret, nil
}

func (f *FileCredentialStore) Has(ctx context.Context, ref string) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return false, nil
	}
	mu := lockForVault(f.dir)
	mu.Lock()
	defer mu.Unlock()

	key, exists, err := f.loadKeyIfPresent()
	if err != nil {
		return false, err
	}
	if !exists {
		return false, nil
	}
	data, err := f.readMap(key)
	if err != nil {
		return false, err
	}
	return data[f.service][ref] != "", nil
}

func (f *FileCredentialStore) Delete(ctx context.Context, ref string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return nil
	}
	mu := lockForVault(f.dir)
	mu.Lock()
	defer mu.Unlock()

	key, exists, err := f.loadKeyIfPresent()
	if err != nil {
		return err
	}
	if !exists {
		return nil
	}
	data, err := f.readMap(key)
	if err != nil {
		return err
	}
	svc := data[f.service]
	if _, ok := svc[ref]; !ok {
		return nil
	}
	delete(svc, ref)
	if len(svc) == 0 {
		delete(data, f.service)
	}
	if len(data) == 0 {
		// Remove the last ciphertext before its key. Never strand other services.
		for _, name := range []string{vaultDataFile, vaultKeyFile} {
			if err := os.Remove(filepath.Join(f.dir, name)); err != nil {
				return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_delete_failed")
			}
		}
		return nil
	}
	return f.writeMap(key, data)
}

func (f *FileCredentialStore) ensureDir() error {
	info, err := os.Lstat(f.dir)
	if errors.Is(err, os.ErrNotExist) {
		if mkErr := os.MkdirAll(f.dir, 0o700); mkErr != nil {
			return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_open_failed")
		}
		return nil
	}
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm()&0o077 != 0 {
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_open_failed")
	}
	return nil
}

func (f *FileCredentialStore) verifyRegularFile(path string) (bool, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return false, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_open_failed")
	}
	return true, nil
}

func (f *FileCredentialStore) loadKeyIfPresent() ([]byte, bool, error) {
	info, err := os.Lstat(f.dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm()&0o077 != 0 {
		return nil, false, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_open_failed")
	}
	keyPath := filepath.Join(f.dir, vaultKeyFile)
	exists, err := f.verifyRegularFile(keyPath)
	if err != nil {
		return nil, false, err
	}
	if !exists {
		if present, err := f.verifyRegularFile(filepath.Join(f.dir, vaultDataFile)); err != nil {
			return nil, false, err
		} else if present {
			return nil, false, damagedVaultError()
		}
		return nil, false, nil
	}
	raw, err := os.ReadFile(keyPath)
	if err != nil {
		return nil, false, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_read_failed")
	}
	if len(raw) != vaultKeyBytes {
		return nil, false, damagedVaultError()
	}
	return raw, true, nil
}

func (f *FileCredentialStore) loadOrCreateKey() ([]byte, error) {
	key, exists, err := f.loadKeyIfPresent()
	if err != nil {
		return nil, err
	}
	if exists {
		return key, nil
	}
	key = make([]byte, vaultKeyBytes)
	if _, err := io.ReadFull(rand.Reader, key); err != nil {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	keyPath := filepath.Join(f.dir, vaultKeyFile)
	file, err := os.OpenFile(keyPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	_, writeErr := file.Write(key)
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(keyPath)
		return nil, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	return key, nil
}

func (f *FileCredentialStore) readMap(key []byte) (map[string]map[string]string, error) {
	dataPath := filepath.Join(f.dir, vaultDataFile)
	exists, err := f.verifyRegularFile(dataPath)
	if err != nil {
		return nil, err
	}
	if !exists {
		return make(map[string]map[string]string), nil
	}
	raw, err := os.ReadFile(dataPath)
	if err != nil {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_read_failed")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_read_failed")
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_read_failed")
	}
	if len(raw) < gcm.NonceSize() {
		return nil, damagedVaultError()
	}
	plaintext, err := gcm.Open(nil, raw[:gcm.NonceSize()], raw[gcm.NonceSize():], nil)
	if err != nil {
		return nil, damagedVaultError()
	}
	out := make(map[string]map[string]string)
	if err := json.Unmarshal(plaintext, &out); err != nil || out == nil {
		return nil, damagedVaultError()
	}
	return out, nil
}

func (f *FileCredentialStore) writeMap(key []byte, data map[string]map[string]string) error {
	plaintext, err := json.Marshal(data)
	if err != nil {
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	ciphertext := gcm.Seal(nonce, nonce, plaintext, nil)

	tmp, err := os.CreateTemp(f.dir, "credentials-*.tmp")
	if err != nil {
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	tmpPath := tmp.Name()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	_, writeErr := tmp.Write(ciphertext)
	syncErr := tmp.Sync()
	closeErr := tmp.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil {
		_ = os.Remove(tmpPath)
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	if err := os.Rename(tmpPath, filepath.Join(f.dir, vaultDataFile)); err != nil {
		_ = os.Remove(tmpPath)
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
	}
	return nil
}
