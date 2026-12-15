//go:build darwin

package provider

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"

	"kipivo.local/kipivo/internal/apperr"
)

const dedicatedFilename = "kipivo.keychain"

// CredentialStoreFactory selects one backend at startup. The private directory
// opts this installation in even when its keychain is temporarily unavailable.
func CredentialStoreFactory(root string) func(string) CredentialStore {
	dir := filepath.Join(root, "credentials")
	if _, err := os.Lstat(dir); root == "" || os.IsNotExist(err) {
		return func(service string) CredentialStore {
			return newOSCredentialStoreWithFallback(root, service)
		}
	}
	path := filepath.Join(dir, dedicatedFilename)
	return func(service string) CredentialStore {
		return &dedicatedKeychain{path: path, service: service}
	}
}

type dedicatedKeychain struct {
	path, service string
}

// File-based keychains require an explicit SecKeychainRef. Load the system
// frameworks lazily so MyGo's CGO-disabled build can use the native unlock UI
// without passing passwords to a subprocess or altering the user search list.
type keychainAPI struct {
	open    func(string, *uintptr) int32
	find    func(uintptr, uint32, string, uint32, string, *uint32, *unsafe.Pointer, *uintptr) int32
	add     func(uintptr, uint32, string, uint32, string, uint32, string, *uintptr) int32
	modify  func(uintptr, uintptr, uint32, string) int32
	remove  func(uintptr) int32
	free    func(uintptr, unsafe.Pointer) int32
	release func(uintptr)
}

var loadKeychainAPI = sync.OnceValues(func() (*keychainAPI, error) {
	api := &keychainAPI{}
	for framework, symbols := range map[string]map[string]any{
		"Security": {
			"SecKeychainOpen":                        &api.open,
			"SecKeychainFindGenericPassword":         &api.find,
			"SecKeychainAddGenericPassword":          &api.add,
			"SecKeychainItemModifyAttributesAndData": &api.modify,
			"SecKeychainItemDelete":                  &api.remove,
			"SecKeychainItemFreeContent":             &api.free,
		},
		"CoreFoundation": {"CFRelease": &api.release},
	} {
		lib, err := purego.Dlopen("/System/Library/Frameworks/"+framework+".framework/"+framework, purego.RTLD_NOW|purego.RTLD_LOCAL)
		if err != nil {
			return nil, err
		}
		for name, fn := range symbols {
			symbol, err := purego.Dlsym(lib, name)
			if err != nil {
				return nil, err
			}
			purego.RegisterFunc(fn, symbol)
		}
	}
	return api, nil
})

func (k *dedicatedKeychain) open(ctx context.Context) (*keychainAPI, uintptr, error) {
	failed := apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_open_failed")
	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}
	if strings.TrimSpace(k.service) == "" || !filepath.IsAbs(k.path) {
		return nil, 0, failed
	}
	dir, err := os.Lstat(filepath.Dir(k.path))
	if err != nil || !dir.IsDir() || dir.Mode().Perm()&0077 != 0 {
		return nil, 0, failed
	}
	file, err := os.Lstat(k.path)
	if err != nil || !file.Mode().IsRegular() || file.Mode().Perm()&0077 != 0 {
		return nil, 0, failed
	}
	api, err := loadKeychainAPI()
	var kc uintptr
	if err != nil || api.open(k.path, &kc) != 0 || kc == 0 {
		return nil, 0, failed
	}
	return api, kc, nil
}

const (
	errSecItemNotFound          = -25300
	errSecDuplicateItem         = -25299
	errSecAuthFailed            = -25293
	errSecInteractionNotAllowed = -25308
)

func isKeychainLockedStatus(status int32) bool {
	return status == errSecAuthFailed || status == errSecInteractionNotAllowed
}

func keychainStatusErr(status int32, fallbackKey string) error {
	if isKeychainLockedStatus(status) {
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_locked")
	}
	return apperr.New(apperr.CodeStorageUnavailable, fallbackKey)
}

// Metadata lookups should never ask macOS to decrypt the password.
func (api *keychainAPI) withItem(kc uintptr, service, ref string, action func(uintptr) error) error {
	var item uintptr
	status := api.find(kc, uint32(len(service)), service, uint32(len(ref)), ref, nil, nil, &item)
	switch status {
	case errSecItemNotFound:
		return action(0)
	case 0:
		if item != 0 {
			defer api.release(item)
			return action(item)
		}
	}
	return keychainStatusErr(status, "provider.keychain_check_failed")
}

func (api *keychainAPI) put(kc uintptr, service, ref, secret string) error {
	modify := func(item uintptr) error {
		if item == 0 {
			return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
		}
		if status := api.modify(item, 0, uint32(len(secret)), secret); status != 0 {
			return keychainStatusErr(status, "provider.keychain_write_failed")
		}
		return nil
	}
	return api.withItem(kc, service, ref, func(item uintptr) error {
		if item != 0 {
			return modify(item)
		}
		status := api.add(kc, uint32(len(service)), service, uint32(len(ref)), ref, uint32(len(secret)), secret, nil)
		switch status {
		case 0:
			return nil
		case errSecDuplicateItem:
			// Another handle inserted the same service/ref after our lookup.
			return api.withItem(kc, service, ref, modify)
		default:
			return keychainStatusErr(status, "provider.keychain_write_failed")
		}
	})
}

func (api *keychainAPI) get(kc uintptr, service, ref string) (string, error) {
	missing := apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	var n uint32
	var data unsafe.Pointer
	status := api.find(kc, uint32(len(service)), service, uint32(len(ref)), ref, &n, &data, nil)
	if status == errSecItemNotFound {
		return "", missing
	}
	if status != 0 || data == nil {
		return "", keychainStatusErr(status, "provider.keychain_read_failed")
	}
	defer api.free(0, data)
	if n == 0 {
		return "", missing
	}
	return string(unsafe.Slice((*byte)(data), n)), nil
}

func (api *keychainAPI) has(kc uintptr, service, ref string) (bool, error) {
	var found bool
	err := api.withItem(kc, service, ref, func(item uintptr) error {
		found = item != 0
		return nil
	})
	return found, err
}

func (api *keychainAPI) deleteItem(kc uintptr, service, ref string) error {
	return api.withItem(kc, service, ref, func(item uintptr) error {
		if item != 0 {
			if status := api.remove(item); status != 0 && status != errSecItemNotFound {
				return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_delete_failed")
			}
		}
		return nil
	})
}

func (k *dedicatedKeychain) Put(ctx context.Context, ref, secret string) error {
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.TrimSpace(secret) == "" {
		return apperr.New(apperr.CodeInvalidCredentials, "provider.invalid_credential_ref")
	}
	api, kc, err := k.open(ctx)
	if err != nil {
		return err
	}
	defer api.release(kc)
	return api.put(kc, k.service, ref, secret)
}

func (k *dedicatedKeychain) Get(ctx context.Context, ref string) (string, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	api, kc, err := k.open(ctx)
	if err != nil {
		return "", err
	}
	defer api.release(kc)
	return api.get(kc, k.service, ref)
}

func (k *dedicatedKeychain) Has(ctx context.Context, ref string) (bool, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return false, nil
	}
	api, kc, err := k.open(ctx)
	if err != nil {
		return false, err
	}
	defer api.release(kc)
	return api.has(kc, k.service, ref)
}

func (k *dedicatedKeychain) Delete(ctx context.Context, ref string) error {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return nil
	}
	api, kc, err := k.open(ctx)
	if err != nil {
		return err
	}
	defer api.release(kc)
	return api.deleteItem(kc, k.service, ref)
}
