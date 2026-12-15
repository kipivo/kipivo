package account

import (
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestBrowserURLAllowlist(t *testing.T) {
	const origin = "http://127.0.0.1:3001"
	raw := "https://accounts.google.com/o/oauth2/v2/auth?code_challenge_method=S256&code_challenge=x&state=valid&redirect_uri=" + url.QueryEscape(origin+"/api/auth/callback/google")
	if authorizationState(raw, "google", origin) != "valid" {
		t.Fatal("valid URL rejected")
	}
	for _, bad := range []string{
		strings.Replace(raw, "https:", "http:", 1),
		strings.Replace(raw, "accounts.google.com", "accounts.google.com.example.invalid", 1),
		strings.Replace(raw, "accounts.google.com", "login@accounts.google.com", 1),
		strings.Replace(raw, "/v2/auth", "/other", 1),
		strings.Replace(raw, "3001", "9999", 1),
		raw + "&state=other", raw + "#fragment", strings.Replace(raw, "S256", "plain", 1),
	} {
		if authorizationState(bad, "google", origin) != "" {
			t.Fatal("unsafe authorization URL")
		}
	}
	ch := make(chan callbackResult, 1)
	handler := loopbackHandler("127.0.0.1:51000", "valid", ch)
	for _, path := range []string{"http://example.invalid/oauth/callback?state=valid&error=cancelled", "http://127.0.0.1:51000/oauth/callback?state=valid&ticket=short", "http://127.0.0.1:51000/other?state=valid&error=cancelled"} {
		r := httptest.NewRequest("GET", path, nil)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 400 || len(ch) > 0 {
			t.Fatal("invalid callback consumed attempt")
		}
	}
}
