package account

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/provider"
)

type SignOutResult struct {
	LocalRemoved   bool `json:"localRemoved"`
	RemoteRevoked  bool `json:"remoteRevoked"`
	RestartBlocked bool `json:"restartBlocked"`
}

// The Account bridge serializes sign-in, sign-out and preference calls.
func NewProfileClient(store provider.CredentialStore, profile string) *Client {
	c := NewClient(store, nil)
	c.profile = profile
	return c
}

func cleanupError() error {
	return apperr.New(apperr.CodeStorageUnavailable, "account.cleanup_pending")
}

func (c *Client) marker(origin string) string {
	return filepath.Join(c.profile, fmt.Sprintf("signout-%x", sha256.Sum256([]byte(origin))))
}
func (c *Client) pending(origin string) bool {
	if c.blocked[origin] {
		return true
	}
	if c.profile == "" {
		return false
	}
	_, err := os.Lstat(c.marker(origin))
	return !errors.Is(err, os.ErrNotExist)
}
func (c *Client) CleanupPending(base string) (bool, error) {
	origin, err := ValidateBaseURL(base)
	return err == nil && c.pending(origin), err
}

func (c *Client) RetryCleanup(ctx context.Context, base string) error {
	origin, err := ValidateBaseURL(base)
	if err != nil {
		return err
	}
	// A late retry must never remove credentials from a subsequent login.
	if !c.pending(origin) {
		return nil
	}
	if c.creds != nil {
		if err := c.creds.Delete(ctx, cookieRef(origin)); err != nil {
			return cleanupError()
		}
		if present, err := c.creds.Has(ctx, cookieRef(origin)); err != nil || present {
			return cleanupError()
		}
	}
	if c.profile != "" {
		if err := os.Remove(c.marker(origin)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return cleanupError()
		}
	}
	delete(c.blocked, origin)
	return nil
}

func (c *Client) SignOut(ctx context.Context, base string) (SignOutResult, error) {
	var result SignOutResult
	origin, err := ValidateBaseURL(base)
	if err != nil {
		return result, err
	}
	// A refused read must not prevent the local cleanup attempt.
	cookie, _ := c.loadCookies(ctx, origin)
	c.blocked[origin] = true
	if c.profile != "" && os.MkdirAll(c.profile, 0700) == nil {
		result.RestartBlocked = os.WriteFile(c.marker(origin), nil, 0600) == nil
	}
	// Remove locally before waiting on the network. Use the old cookie only in memory.
	result.LocalRemoved = c.RetryCleanup(context.WithoutCancel(ctx), origin) == nil
	if cookie != "" {
		resp, data, err := c.doJSON(ctx, http.MethodPost, origin, "/api/auth/sign-out", map[string]any{}, cookie)
		var ack struct {
			Success bool `json:"success"`
		}
		result.RemoteRevoked = err == nil && resp.StatusCode == http.StatusOK && json.Unmarshal(data, &ack) == nil && ack.Success
	}
	return result, nil
}
