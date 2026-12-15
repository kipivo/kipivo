package account

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"kipivo.local/desktop/internal/apperr"
)

// UpdateProfile updates the signed-in user's display name and returns the confirmed profile.
func (c *Client) UpdateProfile(ctx context.Context, base, owner, name string) (User, error) {
	origin, err := ValidateBaseURL(base)
	if err != nil {
		return User{}, err
	}
	trimmed := strings.TrimSpace(name)
	if trimmed == "" || utf8.RuneCountInString(trimmed) > 80 {
		return User{}, apperr.New(apperr.CodeUnsupportedCapability, "account.invalid_name")
	}
	cookie, err := c.ownerCookie(ctx, origin, owner)
	if err != nil {
		return User{}, err
	}
	res, raw, err := c.doJSON(ctx, http.MethodPost, origin, "/api/auth/update-user", map[string]string{
		"name": trimmed,
	}, cookie)
	if err != nil {
		return User{}, err
	}
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return User{}, apperr.New(apperr.CodeInvalidCredentials, "account.oauth_reauthenticate")
	}
	if res.StatusCode != http.StatusOK {
		return User{}, apperr.New(apperr.CodeProviderUnavailable, "account.profile_update_failed")
	}
	if err := c.saveCookies(ctx, origin, res, false); err != nil {
		return User{}, err
	}
	var ack struct {
		Status bool `json:"status"`
	}
	if json.Unmarshal(raw, &ack) != nil || !ack.Status {
		return User{}, apperr.New(apperr.CodeProviderUnavailable, "account.profile_update_failed")
	}
	user, err := c.Session(ctx, origin)
	if err != nil {
		return User{}, err
	}
	if user == nil || user.ID != owner {
		return User{}, apperr.New(apperr.CodeInvalidCredentials, "account.session_changed")
	}
	return *user, nil
}

// SetPassword attaches an initial email/password credential to an OAuth-only account.
func (c *Client) SetPassword(ctx context.Context, base, owner, newPassword string) error {
	origin, err := ValidateBaseURL(base)
	if err != nil {
		return err
	}
	if len(newPassword) < 8 || len(newPassword) > 128 {
		return apperr.New(apperr.CodeInvalidCredentials, "account.invalid_password")
	}
	cookie, err := c.ownerCookie(ctx, origin, owner)
	if err != nil {
		return err
	}
	res, raw, err := c.doJSON(ctx, http.MethodPost, origin, "/api/auth/methods/password", map[string]string{
		"newPassword": newPassword,
	}, cookie)
	if err != nil {
		return err
	}
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return apperr.New(apperr.CodeInvalidCredentials, "account.oauth_reauthenticate")
	}
	if res.StatusCode == http.StatusConflict {
		return apperr.New(apperr.CodeInvalidCredentials, "account.password_already_set")
	}
	var ack struct {
		Status bool `json:"status"`
	}
	if res.StatusCode != http.StatusOK || json.Unmarshal(raw, &ack) != nil || !ack.Status {
		return apperr.New(apperr.CodeInvalidCredentials, "account.invalid_password")
	}
	return nil
}

// ChangePassword updates an existing password and persists any rotated session cookie.
func (c *Client) ChangePassword(ctx context.Context, base, owner, currentPassword, newPassword string, revokeOtherSessions bool) error {
	origin, err := ValidateBaseURL(base)
	if err != nil {
		return err
	}
	if currentPassword == "" || len(newPassword) < 8 || len(newPassword) > 128 {
		return apperr.New(apperr.CodeInvalidCredentials, "account.invalid_password")
	}
	cookie, err := c.ownerCookie(ctx, origin, owner)
	if err != nil {
		return err
	}
	res, raw, err := c.doJSON(ctx, http.MethodPost, origin, "/api/auth/change-password", map[string]any{
		"currentPassword":     currentPassword,
		"newPassword":         newPassword,
		"revokeOtherSessions": revokeOtherSessions,
	}, cookie)
	if err != nil {
		return err
	}
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return apperr.New(apperr.CodeInvalidCredentials, "account.invalid_credentials")
	}
	if res.StatusCode == http.StatusBadRequest {
		var failure struct{ Code string }
		if json.Unmarshal(raw, &failure) == nil && failure.Code == "INVALID_PASSWORD" {
			return apperr.New(apperr.CodeInvalidCredentials, "account.invalid_credentials")
		}
		return apperr.New(apperr.CodeInvalidCredentials, "account.invalid_password")
	}
	if res.StatusCode != http.StatusOK {
		return apperr.New(apperr.CodeProviderUnavailable, "account.password_change_failed")
	}
	return c.saveCookies(ctx, origin, res, false)
}

// DeleteAccount permanently removes the user's cloud account and clears the local session cookie.
func (c *Client) DeleteAccount(ctx context.Context, base, owner, confirmEmail, password string) error {
	origin, err := ValidateBaseURL(base)
	if err != nil {
		return err
	}
	email := strings.TrimSpace(confirmEmail)
	if email == "" || len(email) > 254 {
		return apperr.New(apperr.CodeInvalidCredentials, "account.invalid_email_confirmation")
	}
	cookie, err := c.ownerCookie(ctx, origin, owner)
	if err != nil {
		return err
	}
	payload := map[string]string{"confirmEmail": email}
	if password != "" {
		payload["password"] = password
	}
	res, raw, err := c.doJSON(ctx, http.MethodPost, origin, "/api/auth/methods/delete-account", payload, cookie)
	if err != nil {
		return err
	}
	if res.StatusCode == http.StatusBadRequest {
		return apperr.New(apperr.CodeInvalidCredentials, "account.invalid_email_confirmation")
	}
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		var failure struct{ Error string }
		if json.Unmarshal(raw, &failure) == nil && failure.Error == "invalid_password" {
			return apperr.New(apperr.CodeInvalidCredentials, "account.invalid_credentials")
		}
		return apperr.New(apperr.CodeInvalidCredentials, "account.oauth_reauthenticate")
	}
	var ack struct {
		Deleted bool `json:"deleted"`
	}
	if res.StatusCode != http.StatusOK || json.Unmarshal(raw, &ack) != nil || !ack.Deleted {
		return apperr.New(apperr.CodeProviderUnavailable, "account.delete_failed")
	}
	// Clear local session cookie; if Keychain delete fails, sign-out marker blocks revival.
	if c.creds != nil {
		_ = c.creds.Delete(context.WithoutCancel(ctx), cookieRef(origin))
	}
	return nil
}
