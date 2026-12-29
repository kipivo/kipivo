package host

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"kipivo/internal/sysproxy"
)

var (
	errAccount     = errors.New("ACCOUNT_UNAVAILABLE")
	errCredential  = errors.New("CREDENTIALS_UNAVAILABLE")
	errRevoked     = errors.New("ACCOUNT_REVOKED")
	tokenFormat    = regexp.MustCompile(`^[A-Za-z0-9._~+/=-]+$`)
	userCodeFormat = regexp.MustCompile(`^[A-HJ-NP-Z2-9]{8}$`)
	hostFormat     = regexp.MustCompile(`^[a-zA-Z0-9.-]+$`)
)

const (
	desktopClient          = "kipivo-desktop"
	desktopOrigin          = "tauri://localhost"
	desktopUserAgent       = "Kipivo-Desktop/0.2.0"
	maxTokenLen            = 4096
	maxDeviceResponseBytes = 64 << 10
	authRequestTimeout     = 8 * time.Second
	prefsRequestTimeout    = 5 * time.Second
)

func validOriginURL(raw string, u *url.URL) bool {
	return u.User == nil &&
		u.Opaque == "" &&
		u.RawQuery == "" &&
		!u.ForceQuery &&
		u.Fragment == "" &&
		!strings.Contains(raw, "#") &&
		u.Host != "" &&
		!strings.HasSuffix(u.Host, ":") &&
		(u.EscapedPath() == "" || u.EscapedPath() == "/")
}

// Only a configured issuer is trusted. Never follow verification links supplied
// in a device response, or send credentials to a redirected request.
func siteOrigin(raw string, dev bool) string {
	u, err := url.Parse(raw)
	if err != nil || !validOriginURL(raw, u) {
		return ""
	}
	name := strings.ToLower(u.Hostname())
	if !hostFormat.MatchString(name) && name != "::1" {
		return ""
	}
	if u.Port() != "" {
		n, err := strconv.Atoi(u.Port())
		if err != nil || n <= 0 || n > 65535 {
			return ""
		}
	}
	local := name == "localhost" || name == "127.0.0.1" || name == "::1"
	if u.Scheme != "https" && !(dev && local && u.Scheme == "http") {
		return ""
	}
	return u.Scheme + "://" + strings.ToLower(u.Host)
}

type deviceFlow struct {
	id, code      string
	expires, next time.Time
	interval      time.Duration
}

type deviceReply struct {
	UserCode   string `json:"user_code"`
	DeviceCode string `json:"device_code"`
	Expires    int    `json:"expires_in"`
	Interval   int    `json:"interval"`
	Token      string `json:"access_token"`
	Error      string `json:"error"`
	Code       string `json:"code"`
	Success    bool   `json:"success"`
	User       *struct {
		ID          string
		Name, Email *string
	}
}

type issuer string

type deviceResult struct {
	value  *deviceReply
	status int
	delay  time.Duration
}

var desktopHTTPTransport = func() *http.Transport {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = sysproxy.ProxyFunc
	return tr
}()

func desktopHTTPClient(timeout time.Duration) http.Client {
	return http.Client{
		Timeout:       timeout,
		Transport:     desktopHTTPTransport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func validDesktopToken(token string) bool {
	return token != "" && len(token) <= maxTokenLen && tokenFormat.MatchString(token)
}

func readBoundedBody(body io.Reader, limit int64) ([]byte, bool) {
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, false
	}
	return data, true
}

func (site issuer) newDesktopRequest(ctx context.Context, method, path, token string, body io.Reader) (*http.Request, error) {
	if site == "" {
		return nil, errAccount
	}
	req, err := http.NewRequestWithContext(ctx, method, string(site)+path, body)
	if err != nil {
		return nil, errAccount
	}
	// Existing Kipivo desktop-client origin, checked by the API on precisely
	// these desktop routes. Device approval is exclusively a browser operation.
	req.Header.Set("Origin", desktopOrigin)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", desktopUserAgent)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		if !validDesktopToken(token) {
			return nil, errAccount
		}
		req.Header.Set("Authorization", "Bearer "+token)
	}
	return req, nil
}

func (site issuer) request(ctx context.Context, route, token string, input map[string]string) deviceResult {
	var body io.Reader
	method := "GET"
	if input != nil {
		method = "POST"
		data, _ := json.Marshal(input)
		body = bytes.NewReader(data)
	}
	req, err := site.newDesktopRequest(ctx, method, "/api/auth/"+route, token, body)
	if err != nil {
		return deviceResult{}
	}
	client := desktopHTTPClient(authRequestTimeout)
	resp, err := client.Do(req)
	if err != nil {
		return deviceResult{}
	}
	defer resp.Body.Close()
	return readDeviceResult(resp)
}

func readDeviceResult(resp *http.Response) deviceResult {
	result := deviceResult{status: resp.StatusCode}
	for _, field := range []string{"Retry-After", "X-Retry-After"} {
		if seconds, err := strconv.Atoi(resp.Header.Get(field)); err == nil && seconds > 0 {
			result.delay = max(result.delay, time.Duration(min(seconds, 600))*time.Second)
		}
	}
	data, ok := readBoundedBody(resp.Body, maxDeviceResponseBytes)
	if !ok || json.Unmarshal(data, &result.value) != nil {
		result.status = 0
		result.value = nil
	}
	return result
}

func (site issuer) issue(ctx context.Context) (*deviceFlow, error) {
	result := site.request(ctx, "device/code", "", map[string]string{"client_id": desktopClient})
	v := result.value
	if result.status != 200 || v == nil || !userCodeFormat.MatchString(v.UserCode) || v.DeviceCode == "" || v.UserCode == v.DeviceCode || len(v.DeviceCode) > maxTokenLen || v.Expires < 1 || v.Expires > 600 || v.Interval < 1 || v.Interval > v.Expires {
		return nil, errAccount
	}
	now := time.Now()
	gap := time.Duration(v.Interval) * time.Second
	return &deviceFlow{id: v.DeviceCode, code: v.UserCode, interval: gap, next: now.Add(gap), expires: now.Add(time.Duration(v.Expires) * time.Second)}, nil
}

func (site issuer) exchange(f *deviceFlow) (string, string) {
	// Let an issued exchange finish after Cancel, then revoke a late token.
	result := site.request(context.Background(), "device/token", "", map[string]string{"client_id": desktopClient, "grant_type": "urn:ietf:params:oauth:grant-type:device_code", "device_code": f.id})
	v := result.value
	delay := max(f.interval, result.delay)
	switch {
	case result.status == 200 && v != nil && validDesktopToken(v.Token):
		return v.Token, ""
	case result.status == 0 || result.status == 429 || result.status == 408 || result.status >= 500:
		f.next = time.Now().Add(max(3*time.Second, delay))
		return "", "retry"
	case result.status == 400 && v != nil:
		switch v.Error {
		case "authorization_pending":
			f.next = time.Now().Add(delay)
			return "", ""
		case "slow_down":
			f.interval += 5 * time.Second
			f.next = time.Now().Add(max(f.interval, delay))
			return "", ""
		case "access_denied":
			return "", "denied"
		case "expired_token", "invalid_grant":
			return "", "expired"
		}
	}
	return "", "failed"
}

type viewer struct{ owner, name, email string }

func (site issuer) verify(ctx context.Context, token string) (viewer, error) {
	result := site.request(ctx, "get-session", token, nil)
	v := result.value
	if result.status == 200 && v == nil || result.status == 401 && v != nil && v.Code == "INVALID_DESKTOP_SESSION" {
		return viewer{}, errRevoked
	}
	if result.status != 200 || v == nil || v.User == nil || strings.TrimSpace(v.User.ID) == "" || v.User.Name == nil || v.User.Email == nil || len(*v.User.Email) > 512 || len(*v.User.Name) > 512 {
		return viewer{}, errAccount
	}
	identity, _ := json.Marshal([]string{string(site), v.User.ID})
	return viewer{owner: fingerprint(identity), name: *v.User.Name, email: *v.User.Email}, nil
}

func (site issuer) revoke(token string) bool {
	result := site.request(context.Background(), "sign-out", token, map[string]string{})
	return result.status == 200 && result.value != nil && result.value.Success
}

func (site issuer) preferencesRequest(ctx context.Context, method, token string, body io.Reader) (remotePreferences, error) {
	if !validDesktopToken(token) {
		return remotePreferences{}, errAccount
	}
	req, err := site.newDesktopRequest(ctx, method, "/api/desktop/preferences", token, body)
	if err != nil {
		return remotePreferences{}, errAccount
	}
	client := desktopHTTPClient(prefsRequestTimeout)
	resp, err := client.Do(req)
	if err != nil {
		return remotePreferences{}, errAccount
	}
	defer resp.Body.Close()
	if resp.StatusCode == 401 {
		return remotePreferences{}, errRevoked
	}
	if resp.StatusCode != 200 {
		return remotePreferences{}, errAccount
	}
	data, ok := readBoundedBody(resp.Body, maxDeviceResponseBytes)
	if !ok {
		return remotePreferences{}, errAccount
	}
	var out remotePreferences
	if json.Unmarshal(data, &out) != nil {
		return remotePreferences{}, errAccount
	}
	return out, nil
}

func (site issuer) fetchPreferences(ctx context.Context, token string) (remotePreferences, error) {
	return site.preferencesRequest(ctx, "GET", token, nil)
}

func (site issuer) pushPreferences(ctx context.Context, token string, prefs remotePreferences) (remotePreferences, error) {
	data, err := json.Marshal(prefs)
	if err != nil {
		return remotePreferences{}, errInvalid
	}
	return site.preferencesRequest(ctx, "POST", token, bytes.NewReader(data))
}
