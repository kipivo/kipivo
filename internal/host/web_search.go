package host

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxWebSearchRequestBytes  = 16 << 10
	maxWebSearchResponseBytes = 512 << 10
	maxWebSearchResults       = 8
	maxCredentialRequestBytes = 16 << 10
)

type WebSearchCredential struct {
	Configured bool   `json:"configured"`
	KeyHint    string `json:"keyHint,omitempty"`
	CreatedAt  string `json:"createdAt,omitempty"`
	UpdatedAt  string `json:"updatedAt,omitempty"`
	LastUsedAt string `json:"lastUsedAt,omitempty"`
}

type webSearchRequest struct {
	Query            string `json:"query"`
	Count            int    `json:"count"`
	OriginalQuestion string `json:"originalQuestion,omitempty"`
}

type webSearchResult struct {
	Title            string  `json:"title"`
	URL              string  `json:"url"`
	Snippet          string  `json:"snippet"`
	Summary          string  `json:"summary"`
	SiteName         *string `json:"siteName"`
	ProviderSiteName *string `json:"site_name,omitempty"`
	Date             *string `json:"date"`
	Authority        int     `json:"authority"`
}

type webSearchResponse struct {
	Type    string            `json:"type"`
	Results []webSearchResult `json:"results"`
}

func validWebSearchText(value string, limit int, required bool) bool {
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > limit || len(value) > limit*4 || (required && strings.TrimSpace(value) == "") {
		return false
	}
	for _, r := range value {
		if r < 0x20 && r != '\n' && r != '\t' || r == 0x7f {
			return false
		}
	}
	return true
}

func cleanWebSearchText(value string, limit int) string {
	value = strings.Map(func(r rune) rune {
		if r < 0x20 && r != '\n' && r != '\t' || r == 0x7f {
			return -1
		}
		return r
	}, value)
	runes := []rune(value)
	return string(runes[:min(len(runes), limit)])
}

func normalizeWebSearchResponse(raw []byte) ([]byte, error) {
	var response webSearchResponse
	if !utf8.Valid(raw) || json.Unmarshal(raw, &response) != nil || response.Type != "text" || response.Results == nil || len(response.Results) > maxWebSearchResults {
		return nil, errRuntime
	}
	// Match the account service's field limits. One bad link or overlong
	// summary must not discard other sources in a paid search.
	valid := response.Results[:0]
	for _, result := range response.Results {
		u, err := url.Parse(result.URL)
		if err != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") || !validWebSearchText(result.URL, 2048, true) {
			continue
		}
		result.Title = cleanWebSearchText(result.Title, 512)
		result.Snippet = cleanWebSearchText(result.Snippet, 1200)
		result.Summary = cleanWebSearchText(result.Summary, 4000)
		if result.SiteName == nil {
			result.SiteName = result.ProviderSiteName
		}
		result.ProviderSiteName = nil
		if result.SiteName != nil {
			value := cleanWebSearchText(*result.SiteName, 256)
			result.SiteName = &value
		}
		if result.Date != nil {
			value := cleanWebSearchText(*result.Date, 64)
			result.Date = &value
		}
		result.Authority = min(4, max(-1, result.Authority))
		valid = append(valid, result)
	}
	if len(response.Results) > 0 && len(valid) == 0 {
		return nil, errRuntime
	}
	response.Results = valid
	return json.Marshal(response)
}

func (site issuer) webSearch(ctx context.Context, token string, input webSearchRequest) (int, []byte, error) {
	if !validDesktopToken(token) {
		return 0, nil, errAccount
	}
	body, err := json.Marshal(input)
	if err != nil || len(body) > maxWebSearchRequestBytes {
		return 0, nil, errInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := site.newDesktopRequest(ctx, "POST", "/api/desktop/web-search", token, bytes.NewReader(body))
	if err != nil {
		return 0, nil, errAccount
	}
	client := desktopHTTPClient(20 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, errAccount
	}
	defer resp.Body.Close()
	data, ok := readBoundedBody(resp.Body, maxWebSearchResponseBytes)
	if !ok {
		return resp.StatusCode, nil, errRuntime
	}
	return resp.StatusCode, data, nil
}

func validWebSearchCredentialKey(value string) bool {
	value = strings.TrimSpace(value)
	if len(value) < 8 || len(value) > 4096 || !utf8.ValidString(value) {
		return false
	}
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}

func parseWebSearchCredential(raw []byte) (WebSearchCredential, error) {
	var credential WebSearchCredential
	if json.Unmarshal(raw, &credential) != nil || !credential.Configured && (credential.KeyHint != "" || credential.CreatedAt != "" || credential.UpdatedAt != "" || credential.LastUsedAt != "") {
		return WebSearchCredential{}, errCredential
	}
	if !credential.Configured {
		return credential, nil
	}
	if len(credential.KeyHint) != 4 || !validWebSearchText(credential.KeyHint, 4, true) {
		return WebSearchCredential{}, errCredential
	}
	for _, value := range []string{credential.CreatedAt, credential.UpdatedAt, credential.LastUsedAt} {
		if value != "" {
			if _, err := time.Parse(time.RFC3339Nano, value); err != nil {
				return WebSearchCredential{}, errCredential
			}
		}
	}
	return credential, nil
}

func (site issuer) webSearchCredential(ctx context.Context, token string) (WebSearchCredential, error) {
	if !validDesktopToken(token) {
		return WebSearchCredential{}, errAccount
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := site.newDesktopRequest(ctx, "GET", "/api/desktop/web-search/credential", token, nil)
	if err != nil {
		return WebSearchCredential{}, errAccount
	}
	client := desktopHTTPClient(8 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return WebSearchCredential{}, errAccount
	}
	defer resp.Body.Close()
	data, ok := readBoundedBody(resp.Body, maxCredentialRequestBytes)
	if !ok {
		return WebSearchCredential{}, errCredential
	}
	switch resp.StatusCode {
	case 200:
		return parseWebSearchCredential(data)
	case 401:
		return WebSearchCredential{}, errAccount
	case 503:
		return WebSearchCredential{}, errCredential
	default:
		return WebSearchCredential{}, errCredential
	}
}

func (site issuer) setWebSearchCredential(ctx context.Context, token, key string) (WebSearchCredential, error) {
	if !validDesktopToken(token) {
		return WebSearchCredential{}, errAccount
	}
	if !validWebSearchCredentialKey(key) {
		return WebSearchCredential{}, errInvalid
	}
	body, err := json.Marshal(struct {
		Key string `json:"key"`
	}{Key: strings.TrimSpace(key)})
	if err != nil || len(body) > maxCredentialRequestBytes {
		return WebSearchCredential{}, errInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := site.newDesktopRequest(ctx, "POST", "/api/desktop/web-search/credential", token, bytes.NewReader(body))
	if err != nil {
		return WebSearchCredential{}, errAccount
	}
	client := desktopHTTPClient(8 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return WebSearchCredential{}, errAccount
	}
	defer resp.Body.Close()
	data, ok := readBoundedBody(resp.Body, maxCredentialRequestBytes)
	if !ok {
		return WebSearchCredential{}, errCredential
	}
	switch resp.StatusCode {
	case 200:
		return parseWebSearchCredential(data)
	case 400:
		return WebSearchCredential{}, errInvalid
	case 401:
		return WebSearchCredential{}, errAccount
	case 503:
		return WebSearchCredential{}, errCredential
	default:
		return WebSearchCredential{}, errCredential
	}
}

func (site issuer) removeWebSearchCredential(ctx context.Context, token string) error {
	if !validDesktopToken(token) {
		return errAccount
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := site.newDesktopRequest(ctx, "DELETE", "/api/desktop/web-search/credential", token, nil)
	if err != nil {
		return errAccount
	}
	client := desktopHTTPClient(8 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return errAccount
	}
	defer resp.Body.Close()
	data, ok := readBoundedBody(resp.Body, maxCredentialRequestBytes)
	if !ok {
		return errCredential
	}
	switch resp.StatusCode {
	case 200:
		credential, parseErr := parseWebSearchCredential(data)
		if parseErr != nil || credential.Configured {
			return errCredential
		}
		return nil
	case 401:
		return errAccount
	case 503:
		return errCredential
	default:
		return errCredential
	}
}

func (h *Host) WebSearchCredential(ctx context.Context, rev int) (WebSearchCredential, error) {
	site, token, unlock, err := h.webSearchSession(rev, false)
	if err != nil {
		return WebSearchCredential{}, err
	}
	defer unlock()
	return site.webSearchCredential(ctx, token)
}

func (h *Host) SaveWebSearchCredential(ctx context.Context, rev int, key string) (WebSearchCredential, error) {
	if !validWebSearchCredentialKey(key) {
		return WebSearchCredential{}, errInvalid
	}
	site, token, unlock, err := h.webSearchSession(rev, true)
	if err != nil {
		return WebSearchCredential{}, err
	}
	defer unlock()
	return site.setWebSearchCredential(ctx, token, key)
}

func (h *Host) RemoveWebSearchCredential(ctx context.Context, rev int) error {
	site, token, unlock, err := h.webSearchSession(rev, true)
	if err != nil {
		return err
	}
	defer unlock()
	return site.removeWebSearchCredential(ctx, token)
}

// Credential requests need a serialized account operation, but must not hold
// the workspace mutex while waiting on the API. The selected issuer and token
// are copied under the revision lock and the dedicated gate remains held for
// the request lifetime.
func (h *Host) webSearchSession(rev int, mutation bool) (issuer, string, func(), error) {
	if h.runtime.webSearchDisabled {
		return "", "", func() {}, errCredential
	}
	if !h.webSearchMu.TryLock() {
		return "", "", func() {}, errBusy
	}
	unlock := func() { h.webSearchMu.Unlock() }
	if err := h.lockRevision(rev); err != nil {
		unlock()
		return "", "", func() {}, err
	}
	if mutation && h.turns.busy() {
		h.mu.Unlock()
		unlock()
		return "", "", func() {}, errBusy
	}
	if h.auth.offline() || h.auth.token == "" || h.auth.site == "" {
		h.mu.Unlock()
		unlock()
		return "", "", func() {}, errAccount
	}
	site, token := h.auth.site, h.auth.token
	h.mu.Unlock()
	return site, token, unlock, nil
}

// Use the same local decision for the WebView and the turn snapshot.
// Remote permission is checked only when a search actually runs.
func (h *Host) webSearchDisabled() bool {
	return h.runtime.webSearchDisabled || h.runtime.terminalProfile != "" || h.auth.site == "" || !h.auth.ready()
}

func (t *tools) webSearchAllowed() bool {
	return (!t.background || t.chatID > 0) && !t.searchDisabled && !t.runtime.webSearchDisabled && t.runtime.terminalProfile == "" && t.accountSite != ""
}

func (t *tools) canSearchWeb() bool {
	return t.webSearchAllowed() &&
		(validDesktopToken(t.accountToken) || (t.accountToken == "" && t.directSearch != nil))
}

// The site controls direct search from local profiles. Check its decision
// only on an actual lookup. Never send the query, model key or device token,
// follow a redirect or retain a positive decision for a later lookup.
func (site issuer) localSearchAllowed(ctx context.Context) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, string(site)+"/api/capabilities", nil)
	if err != nil {
		return false
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Cache-Control", "no-cache")
	client := desktopHTTPClient(3 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	raw, ok := readBoundedBody(resp.Body, 16<<10)
	var policy struct {
		WebSearch bool `json:"webSearch"`
	}
	return ok && json.Unmarshal(raw, &policy) == nil && policy.WebSearch
}

func (t *tools) webSearch(ctx context.Context, raw string) (string, []byte) {
	if ctx.Err() != nil {
		return "failed", nil
	}
	if !t.canSearchWeb() {
		return "account_required", nil
	}
	if len(raw) == 0 || len(raw) > maxWebSearchRequestBytes || strings.ContainsAny(raw, "\r\n\t\x00") {
		return "invalid", nil
	}
	var input webSearchRequest
	if json.Unmarshal([]byte(raw), &input) != nil {
		return "invalid", nil
	}
	input.Query = strings.TrimSpace(input.Query)
	input.OriginalQuestion = strings.TrimSpace(input.OriginalQuestion)
	if input.Count == 0 {
		input.Count = 5
	}
	if input.Count < 1 || input.Count > maxWebSearchResults || !validWebSearchText(input.Query, 2000, true) || !validWebSearchText(input.OriginalQuestion, 2000, false) {
		return "invalid", nil
	}
	if strings.Contains(input.Query, "__KIPIVO_SECRET_") {
		return "invalid", nil
	}
	if t.accountToken == "" {
		if t.directSearch.remaining <= 0 {
			return "rate_limited", nil
		}
		if !t.accountSite.localSearchAllowed(ctx) {
			return "search_unavailable", nil
		}
		return t.directSearch.search(ctx, input)
	}
	status, data, err := t.accountSite.webSearch(ctx, t.accountToken, input)
	if err != nil {
		if errors.Is(err, errInvalid) {
			return "invalid", nil
		}
		return "failed", nil
	}
	switch status {
	case 200:
		data, err = normalizeWebSearchResponse(data)
		if err != nil {
			return "failed", nil
		}
		return "ok", data
	case 409:
		// A missing account credential is the only fallback. Never repeat a
		// charged lookup after a timeout, expired session or upstream error.
		var conflict struct{ Code string }
		if json.Unmarshal(data, &conflict) != nil || conflict.Code != "NOT_CONFIGURED" || ctx.Err() != nil {
			return "failed", nil
		}
		if t.directSearch != nil {
			return t.directSearch.search(ctx, input)
		}
		return "not_configured", nil
	case 401:
		return "account_required", nil
	case 429:
		return "rate_limited", nil
	case 400, 413:
		return "invalid", nil
	default:
		return "failed", nil
	}
}
