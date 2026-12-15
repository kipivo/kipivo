package provider

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"kipivo.local/kipivo/internal/apperr"
)

// Old versions could write two different values for a reference with no
// revision or tombstone. Never guess which is current, or authenticate from
// the file. A fresh login or a replacement API key resolves the ambiguity.
type legacyGuard struct {
	mu      sync.Mutex
	primary CredentialStore
	legacy  *FileCredentialStore
}

func guardLegacyVault(root, service string, primary CredentialStore) CredentialStore {
	if root == "" {
		return primary
	}
	if _, err := os.Lstat(filepath.Join(root, vaultDirName)); errors.Is(err, os.ErrNotExist) {
		return primary
	}
	return &legacyGuard{primary: primary, legacy: NewFileCredentialStore(root, service)}
}

// A damaged vault cannot be edited without losing unrelated accounts.
// Record successful replacements per service and reference. The marker is
// empty and is consulted only when the original vault cannot be decrypted.
func (g *legacyGuard) marker(ref string) string {
	digest := sha256.Sum256([]byte(g.legacy.service + "\x00" + strings.TrimSpace(ref)))
	return filepath.Join(g.legacy.dir, fmt.Sprintf("replaced-%x", digest))
}

func (g *legacyGuard) check(ctx context.Context, ref string) error {
	pending, err := g.legacy.Has(ctx, ref)
	if errors.Is(err, errDamagedVault) {
		replaced, err := g.legacy.verifyRegularFile(g.marker(ref))
		if err != nil || replaced {
			return err
		}
		// A signed-out account stays signed out. Never read an unverified
		// OS entry, even if it appears between Has and Get.
		present, err := g.primary.Has(ctx, ref)
		if err != nil {
			return err
		}
		if !present {
			return apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
		}
		pending = true
	} else if err != nil {
		return err
	}
	if pending {
		return apperr.New(apperr.CodeInvalidCredentials, "provider.credential_reentry_required")
	}
	return nil
}

func (g *legacyGuard) Get(ctx context.Context, ref string) (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.check(ctx, ref); err != nil {
		return "", err
	}
	return g.primary.Get(ctx, ref)
}

func (g *legacyGuard) Has(ctx context.Context, ref string) (bool, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.check(ctx, ref); err != nil {
		if failure, ok := errors.AsType[*apperr.Error](err); ok && failure.Code == apperr.CodeInvalidCredentials {
			return false, nil
		}
		return false, err
	}
	return g.primary.Has(ctx, ref)
}

func (g *legacyGuard) Put(ctx context.Context, ref, secret string) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	pending, err := g.legacy.Has(ctx, ref)
	if errors.Is(err, errDamagedVault) {
		return g.replace(ctx, ref, secret)
	}
	if err != nil {
		return err
	}
	if err := g.primary.Put(ctx, ref, secret); err != nil {
		return err
	}
	if pending {
		return g.legacy.Delete(context.WithoutCancel(ctx), ref)
	}
	return nil
}

func (g *legacyGuard) replace(ctx context.Context, ref, secret string) error {
	path := g.marker(ref)
	exists, err := g.legacy.verifyRegularFile(path)
	if err != nil {
		return err
	}
	if exists {
		return g.primary.Put(ctx, ref, secret)
	}
	// Check write access before changing the OS entry. Publish only after
	// a successful write so a cancelled prompt cannot unlock an old key.
	failed := apperr.New(apperr.CodeStorageUnavailable, "provider.credential_recovery_failed")
	tmp, err := os.CreateTemp(g.legacy.dir, ".replacing-*")
	if err != nil {
		return failed
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Close(); err != nil {
		return failed
	}
	if err := g.primary.Put(ctx, ref, secret); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		return failed
	}
	return nil
}

func (g *legacyGuard) Delete(ctx context.Context, ref string) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := g.primary.Delete(ctx, ref); err != nil {
		return err
	}
	if err := g.legacy.Delete(context.WithoutCancel(ctx), ref); err != nil && !errors.Is(err, errDamagedVault) {
		return err
	}
	if err := os.Remove(g.marker(ref)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return apperr.New(apperr.CodeStorageUnavailable, "provider.credential_recovery_failed")
	}
	return nil
}
