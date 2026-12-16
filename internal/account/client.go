// Package account implements the desktop Go HTTP client for the Kipivo
// Better Auth API, keeping session cookies inside Go and the OS credential store.
package account

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"runtime"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
)

// DefaultBaseURL is the local loopback Kipivo API origin for development.
const DefaultBaseURL = "http://127.0.0.1:3001"

// User is the public account identity returned across the desktop bridge.
type User struct {
	WorkspaceID string `json:"workspaceId,omitempty"`
	ID          string `json:"id"`
	Name        string `json:"name"`
	Email       string `json:"email"`
}

// SignInInput holds email/password sign-in credentials.
type SignInInput struct {
	BaseURL  string `json:"baseUrl,omitempty"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

// SignUpInput holds email/password registration fields.
type SignUpInput struct {
	BaseURL  string `json:"baseUrl,omitempty"`
	Name     string `json:"name"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

// SyncedPreferences represents the optional non-sensitive preference record stored in the cloud.
type SyncedPreferences struct {
	Synced    bool    `json:"synced"`
	Theme     string  `json:"theme"`
	Revision  int     `json:"revision"`
	UpdatedAt *string `json:"updatedAt,omitempty"`
}

// UpdateSyncedPreferencesInput updates the synced theme preference with optimistic revision check.
type UpdateSyncedPreferencesInput struct {
	BaseURL          string `json:"baseUrl,omitempty"`
	Theme            string `json:"theme"`
	ExpectedRevision int    `json:"expectedRevision"`
}

// DeleteSyncedPreferencesInput clears the synced preference while retaining a tombstone revision.
type DeleteSyncedPreferencesInput struct {
	BaseURL          string `json:"baseUrl,omitempty"`
	ExpectedRevision int    `json:"expectedRevision"`
}

// Client talks to Better Auth over HTTP while storing session cookies in
// provider.CredentialStore rather than SQLite or WebView localStorage.
type Client struct {
	profile    string
	blocked    map[string]bool
	creds      provider.CredentialStore
	httpClient *http.Client
}

// NewClient constructs an account HTTP client backed by creds.
func NewClient(creds provider.CredentialStore, httpClient *http.Client) *Client {
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 15 * time.Second}
	}
	transport := *httpClient
	transport.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Client{creds: creds, httpClient: &transport, blocked: make(map[string]bool)}
}

// ValidateBaseURL accepts only HTTPS origins or local loopback HTTP origins.
func ValidateBaseURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		trimmed = DefaultBaseURL
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "account.invalid_base_url")
	}
	if u.Path != "" && u.Path != "/" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "account.invalid_base_url")
	}
	host := u.Hostname()
	isLoopback := host == "127.0.0.1" || host == "localhost" || host == "::1"
	if u.Scheme != "https" && !(u.Scheme == "http" && isLoopback) {
		return "", apperr.New(apperr.CodeInvalidCredentials, "account.insecure_base_url")
	}
	return u.Scheme + "://" + strings.ToLower(u.Host), nil
}

func cookieRef(origin string) string {
	return "account/session/" + origin
}

func extractCookieHeader(resp *http.Response) string {
	rawCookies := resp.Header.Values("Set-Cookie")
	if len(rawCookies) == 0 {
		return ""
	}
	pairs := make([]string, 0, len(rawCookies))
	for _, raw := range rawCookies {
		pair, _, _ := strings.Cut(raw, ";")
		pair = strings.TrimSpace(pair)
		if pair != "" {
			pairs = append(pairs, pair)
		}
	}
	return strings.Join(pairs, "; ")
}

func (c *Client) saveCookies(ctx context.Context, origin string, resp *http.Response, required bool) error {
	header := extractCookieHeader(resp)
	if header == "" {
		if required {
			return apperr.New(apperr.CodeInvalidCredentials, "account.session_unconfirmed")
		}
		return nil
	}
	if c.creds == nil {
		return apperr.New(apperr.CodeStorageUnavailable, "account.session_save_failed")
	}
	if err := c.creds.Put(ctx, cookieRef(origin), header); err != nil {
		var ae *apperr.Error
		if errors.As(err, &ae) && ae.DisplayKey == "provider.keychain_locked" {
			return apperr.New(apperr.CodeStorageUnavailable, "account.keychain_locked")
		}
		return apperr.New(apperr.CodeStorageUnavailable, "account.session_save_failed")
	}
	return nil
}

func (c *Client) loadCookies(ctx context.Context, origin string) (string, error) {
	if c.pending(origin) || c.creds == nil {
		return "", nil
	}
	cookie, err := c.creds.Get(ctx, cookieRef(origin))
	if err != nil {
		if failure, ok := errors.AsType[*apperr.Error](err); ok {
			switch failure.DisplayKey {
			case "provider.credential_reentry_required":
				return "", apperr.New(apperr.CodeStorageUnavailable, "account.credential_reentry_required")
			case "provider.keychain_not_ready":
				return "", apperr.New(apperr.CodeStorageUnavailable, "account.keychain_not_ready")
			case "provider.keychain_locked":
				return "", apperr.New(apperr.CodeStorageUnavailable, "account.keychain_locked")
			}
			if failure.Code == apperr.CodeInvalidCredentials {
				return "", nil
			}
		}
		return "", apperr.New(apperr.CodeStorageUnavailable, "account.session_read_failed")
	}
	return strings.TrimSpace(cookie), nil
}

type authUserEnvelope struct {
	User *User `json:"user"`
}

func (c *Client) doJSON(ctx context.Context, method, origin, path string, body any, cookie string) (*http.Response, []byte, error) {
	var bodyReader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, nil, apperr.New(apperr.CodeProviderUnavailable, "account.encode_failed")
		}
		bodyReader = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, origin+path, bodyReader)
	if err != nil {
		return nil, nil, apperr.New(apperr.CodeProviderUnavailable, "account.request_invalid")
	}
	req.Header.Set("Origin", origin)
	req.Header.Set("User-Agent", "Kipivo/"+runtime.GOOS)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, nil, apperr.New(apperr.CodeProviderUnavailable, "account.service_unavailable")
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return resp, nil, apperr.New(apperr.CodeProviderUnavailable, "account.read_failed")
	}
	return resp, data, nil
}

// Session checks the active account session and updates any renewed session cookie.
func (c *Client) Session(ctx context.Context, baseURL string) (*User, error) {
	return c.checkSession(ctx, baseURL, true)
}

// CheckSession verifies stored credentials without racing a GUI sign-out or
// account change by overwriting the GUI's cookie after a slow response.
func (c *Client) CheckSession(ctx context.Context, baseURL string) (*User, error) {
	return c.checkSession(ctx, baseURL, false)
}
func (c *Client) checkSession(ctx context.Context, baseURL string, update bool) (*User, error) {
	origin, err := ValidateBaseURL(baseURL)
	if err != nil {
		return nil, err
	}
	cookie, err := c.loadCookies(ctx, origin)
	if err != nil {
		return nil, err
	}
	if cookie == "" {
		return nil, nil
	}

	resp, data, err := c.doJSON(ctx, http.MethodGet, origin, "/api/auth/get-session", nil, cookie)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusUnauthorized {
		if update && c.creds != nil {
			_ = c.creds.Delete(ctx, cookieRef(origin))
		}
		return nil, nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, apperr.New(apperr.CodeProviderUnavailable, "account.session_check_failed")
	}

	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		if update && c.creds != nil {
			_ = c.creds.Delete(ctx, cookieRef(origin))
		}
		return nil, nil
	}
	var env authUserEnvelope
	if err := json.Unmarshal(trimmed, &env); err != nil {
		return nil, apperr.New(apperr.CodeProviderUnavailable, "account.invalid_response")
	}
	if !update {
		return env.User, nil
	}
	if err := c.saveCookies(ctx, origin, resp, false); err != nil {
		return nil, err
	}
	return env.User, nil
}

// SignIn authenticates with email and password and stores the session cookie in OS credentials.
func (c *Client) SignIn(ctx context.Context, in SignInInput) (User, error) {
	origin, err := ValidateBaseURL(in.BaseURL)
	if err != nil {
		return User{}, err
	}
	if c.pending(origin) {
		return User{}, cleanupError()
	}
	email := strings.TrimSpace(in.Email)
	if email == "" || in.Password == "" {
		return User{}, apperr.New(apperr.CodeInvalidCredentials, "account.missing_credentials")
	}

	resp, data, err := c.doJSON(ctx, http.MethodPost, origin, "/api/auth/sign-in/email", map[string]string{
		"email":    email,
		"password": in.Password,
	}, "")
	if err != nil {
		return User{}, err
	}
	if resp.StatusCode == http.StatusForbidden {
		var failure struct{ Code string }
		if json.Unmarshal(data, &failure) == nil && failure.Code == "EMAIL_NOT_VERIFIED" {
			return User{}, apperr.New(apperr.CodeInvalidCredentials, "account.verify_email")
		}
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return User{}, apperr.New(apperr.CodeInvalidCredentials, "account.invalid_credentials")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return User{}, apperr.New(apperr.CodeProviderUnavailable, "account.sign_in_failed")
	}

	return c.acceptSession(ctx, origin, resp, data)
}

// A new login must never be confirmed with a cookie left over from an earlier session.
func (c *Client) acceptSession(ctx context.Context, origin string, resp *http.Response, data []byte) (User, error) {
	var env authUserEnvelope
	if err := json.Unmarshal(data, &env); err != nil || env.User == nil || env.User.ID == "" {
		return User{}, apperr.New(apperr.CodeProviderUnavailable, "account.invalid_response")
	}
	if err := c.saveCookies(ctx, origin, resp, true); err != nil {
		return User{}, err
	}
	return *env.User, nil
}

// SignUp registers a new account and stores the initial session cookie in OS credentials.
func (c *Client) SignUp(ctx context.Context, in SignUpInput) (User, error) {
	origin, err := ValidateBaseURL(in.BaseURL)
	if err != nil {
		return User{}, err
	}
	name := strings.TrimSpace(in.Name)
	if c.pending(origin) {
		return User{}, cleanupError()
	}
	email := strings.TrimSpace(in.Email)
	if name == "" || email == "" || len(in.Password) < 8 {
		return User{}, apperr.New(apperr.CodeInvalidCredentials, "account.invalid_sign_up")
	}

	resp, data, err := c.doJSON(ctx, http.MethodPost, origin, "/api/auth/sign-up/email", map[string]string{
		"name":     name,
		"email":    email,
		"password": in.Password,
	}, "")
	if err != nil {
		return User{}, err
	}
	if resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusConflict || resp.StatusCode == http.StatusUnprocessableEntity {
		var failure struct{ Code string }
		if json.Unmarshal(data, &failure) == nil && failure.Code == "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" {
			return User{}, apperr.New(apperr.CodeInvalidCredentials, "account.email_in_use")
		}
		return User{}, apperr.New(apperr.CodeInvalidCredentials, "account.sign_up_rejected")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return User{}, apperr.New(apperr.CodeProviderUnavailable, "account.sign_up_failed")
	}

	var signup struct{ Token json.RawMessage }
	if json.Unmarshal(data, &signup) == nil && string(signup.Token) == "null" {
		return User{}, apperr.New(apperr.CodeInvalidCredentials, "account.verify_email")
	}
	return c.acceptSession(ctx, origin, resp, data)
}

// GetSyncedPreferences reads the authenticated user's synced non-sensitive preferences.
func (c *Client) GetSyncedPreferences(ctx context.Context, baseURL string) (SyncedPreferences, error) {
	origin, err := ValidateBaseURL(baseURL)
	if err != nil {
		return SyncedPreferences{}, err
	}
	cookie, err := c.loadCookies(ctx, origin)
	if err != nil {
		return SyncedPreferences{}, err
	}
	if cookie == "" {
		return SyncedPreferences{}, apperr.New(apperr.CodeInvalidCredentials, "account.not_signed_in")
	}
	resp, data, err := c.doJSON(ctx, http.MethodGet, origin, "/api/sync/preferences", nil, cookie)
	if err != nil {
		return SyncedPreferences{}, err
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return SyncedPreferences{}, apperr.New(apperr.CodeInvalidCredentials, "account.not_signed_in")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return SyncedPreferences{}, apperr.New(apperr.CodeProviderUnavailable, "sync.fetch_failed")
	}
	var out SyncedPreferences
	if err := json.Unmarshal(data, &out); err != nil {
		return SyncedPreferences{}, apperr.New(apperr.CodeProviderUnavailable, "account.invalid_response")
	}
	return out, nil
}

// PutSyncedPreferences updates the synced theme preference with optimistic conflict detection.
func (c *Client) PutSyncedPreferences(ctx context.Context, in UpdateSyncedPreferencesInput) (SyncedPreferences, error) {
	origin, err := ValidateBaseURL(in.BaseURL)
	if err != nil {
		return SyncedPreferences{}, err
	}
	cookie, err := c.loadCookies(ctx, origin)
	if err != nil {
		return SyncedPreferences{}, err
	}
	if cookie == "" {
		return SyncedPreferences{}, apperr.New(apperr.CodeInvalidCredentials, "account.not_signed_in")
	}
	resp, data, err := c.doJSON(ctx, http.MethodPut, origin, "/api/sync/preferences", map[string]any{
		"theme":            in.Theme,
		"expectedRevision": in.ExpectedRevision,
	}, cookie)
	if err != nil {
		return SyncedPreferences{}, err
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return SyncedPreferences{}, apperr.New(apperr.CodeInvalidCredentials, "account.not_signed_in")
	}
	if resp.StatusCode == http.StatusConflict {
		return SyncedPreferences{}, apperr.New(apperr.CodeStaleSelection, "sync.revision_conflict")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return SyncedPreferences{}, apperr.New(apperr.CodeProviderUnavailable, "sync.update_failed")
	}
	var out SyncedPreferences
	if err := json.Unmarshal(data, &out); err != nil {
		return SyncedPreferences{}, apperr.New(apperr.CodeProviderUnavailable, "account.invalid_response")
	}
	return out, nil
}

// DeleteSyncedPreferences removes the user's synced non-sensitive preferences from the server
// and returns the incremented tombstone revision.
func (c *Client) DeleteSyncedPreferences(ctx context.Context, in DeleteSyncedPreferencesInput) (SyncedPreferences, error) {
	origin, err := ValidateBaseURL(in.BaseURL)
	if err != nil {
		return SyncedPreferences{}, err
	}
	cookie, err := c.loadCookies(ctx, origin)
	if err != nil {
		return SyncedPreferences{}, err
	}
	if cookie == "" {
		return SyncedPreferences{}, apperr.New(apperr.CodeInvalidCredentials, "account.not_signed_in")
	}
	resp, data, err := c.doJSON(ctx, http.MethodDelete, origin, "/api/sync/preferences", map[string]any{
		"expectedRevision": in.ExpectedRevision,
	}, cookie)
	if err != nil {
		return SyncedPreferences{}, err
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return SyncedPreferences{}, apperr.New(apperr.CodeInvalidCredentials, "account.not_signed_in")
	}
	if resp.StatusCode == http.StatusConflict {
		return SyncedPreferences{}, apperr.New(apperr.CodeStaleSelection, "sync.revision_conflict")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return SyncedPreferences{}, apperr.New(apperr.CodeProviderUnavailable, "sync.delete_failed")
	}
	var out SyncedPreferences
	if err := json.Unmarshal(data, &out); err != nil {
		return SyncedPreferences{}, apperr.New(apperr.CodeProviderUnavailable, "account.invalid_response")
	}
	return out, nil
}
