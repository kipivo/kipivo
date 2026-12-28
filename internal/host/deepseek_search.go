package host

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"

	"kipivo/internal/corews"
)

const (
	deepSeekSearchURL = "https://api.deepseek.com/v1/tools/search"
	maxDirectSearches = 4
)

// The model's display name and the endpoint chosen by a fallback provider
// never select a credential. A turn may only reuse its primary, official
// DeepSeek connection. The destination is fixed and redirects are disabled.
type deepSeekSearch struct {
	key       string
	client    http.Client
	remaining int
}

func isDeepSeekEndpoint(baseURL string) bool {
	u, err := url.Parse(baseURL)
	if err != nil || u.Scheme != "https" || u.User != nil || !strings.EqualFold(u.Hostname(), "api.deepseek.com") ||
		(u.Port() != "" && u.Port() != "443") || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return false
	}
	switch strings.TrimSuffix(u.EscapedPath(), "/") {
	case "", "/v1", "/anthropic", "/anthropic/v1":
		return true
	default:
		return false
	}
}

func supportsDirectSearch(model corews.ProviderConfig) bool {
	return isDeepSeekEndpoint(model.BaseURL) && validWebSearchCredentialKey(model.APIKey)
}

func deepSeekFor(model corews.ProviderConfig) *deepSeekSearch {
	if !supportsDirectSearch(model) {
		return nil
	}
	return &deepSeekSearch{key: model.APIKey, client: desktopHTTPClient(20 * time.Second), remaining: maxDirectSearches}
}

func (s *deepSeekSearch) search(ctx context.Context, input webSearchRequest) (string, []byte) {
	if s.remaining <= 0 {
		return "rate_limited", nil
	}
	// Do not forward a prompt, project path, originalQuestion, account token
	// or any unrecognized tool arguments. Only the public query is needed.
	body, err := json.Marshal(struct {
		Query       string `json:"query"`
		Count       int    `json:"count"`
		NeedContent bool   `json:"need_content"`
	}{input.Query, input.Count, false})
	if err != nil || len(body) > maxWebSearchRequestBytes {
		return "invalid", nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, deepSeekSearchURL, bytes.NewReader(body))
	if err != nil {
		return "failed", nil
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+s.key)
	s.remaining--
	res, err := s.client.Do(req)
	if err != nil {
		return "failed", nil
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return "invalid_deepseek_key", nil
	case http.StatusPaymentRequired:
		return "insufficient_balance", nil
	case http.StatusTooManyRequests:
		return "rate_limited", nil
	case http.StatusBadRequest, http.StatusRequestEntityTooLarge:
		return "invalid", nil
	default:
		return "failed", nil
	}
	raw, ok := readBoundedBody(res.Body, maxWebSearchResponseBytes)
	if !ok {
		return "failed", nil
	}
	data, err := normalizeWebSearchResponse(raw)
	if err != nil {
		return "failed", nil
	}
	return "ok", data
}
