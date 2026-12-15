package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo.local/desktop/internal/account"
	"kipivo.local/desktop/internal/provider"
)

func TestBrowserSignInAndLink(t *testing.T) {
	a := testHost(t)
	store := provider.NewMemoryCredentialStore()
	a.client = account.NewClient(store, nil)
	var port atomic.Int32
	var calls atomic.Int32
	var linked atomic.Bool
	var proof atomic.Value
	const state = "fixture-state"
	ticket := base64.RawURLEncoding.EncodeToString([]byte(rand.Text() + rand.Text())[:32])
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		origin := "http://" + r.Host
		switch r.URL.Path {
		case "/api/auth/desktop/start":
			var in struct {
				Port                int32
				Link                bool
				Provider, Challenge string
			}
			if json.NewDecoder(r.Body).Decode(&in) != nil || in.Port < 1024 || in.Provider != "github" || in.Link != (r.Header.Get("Cookie") == "session=active") {
				t.Error("bad start or unexpected session")
				w.WriteHeader(400)
				return
			}
			linked.Store(in.Link)
			port.Store(in.Port)
			proof.Store(in.Challenge)
			http.SetCookie(w, &http.Cookie{Name: "state", Value: "signed"})
			dest := "https://github.com/login/oauth/authorize?code_challenge_method=S256&code_challenge=example&state=" + state + "&redirect_uri=" + url.QueryEscape(origin+"/api/auth/callback/github")
			_ = json.NewEncoder(w).Encode(map[string]string{"url": dest})
		case "/api/auth/desktop/exchange":
			var in struct{ Ticket, Verifier string }
			if json.NewDecoder(r.Body).Decode(&in) != nil || in.Ticket != ticket || r.Header.Get("Cookie") != "state=signed" {
				t.Error("bad exchange")
				w.WriteHeader(400)
				return
			}
			hash := sha256.Sum256([]byte(in.Verifier))
			if base64.RawURLEncoding.EncodeToString(hash[:]) != proof.Load() {
				t.Error("bad PKCE proof")
			}
			calls.Add(1)
			if linked.Load() {
				fmt.Fprint(w, `{"linked":true}`)
				return
			}
			http.SetCookie(w, &http.Cookie{Name: "session", Value: "active"})
			fmt.Fprint(w, `{"user":{"id":"owner"}}`)
		case "/api/auth/get-session":
			if r.Header.Get("Cookie") != "session=active" {
				t.Error("missing session cookie")
			}
			fmt.Fprint(w, `{"user":{"id":"owner"}}`)
		default:
			t.Error("unexpected request")
			w.WriteHeader(400)
		}
	}))
	defer service.Close()
	a.baseURL = service.URL
	a.openBrowser = func(raw string) error {
		if !strings.HasPrefix(raw, "https://github.com/login/oauth/authorize?") {
			t.Fatal("untrusted browser destination")
		}
		client := http.Client{Timeout: time.Second * 3}
		for _, key := range []string{"wrong", state} {
			res, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/oauth/callback?ticket=%s&state=%s", port.Load(), ticket, key))
			if err != nil {
				return err
			}
			res.Body.Close()
			if (res.StatusCode == 200) != (key == state) {
				t.Fatal("callback did not check state")
			}
		}
		return nil
	}
	if _, err := a.SocialLogin("other", ""); err == nil {
		t.Fatal("unexpected provider")
	}
	user, err := a.SocialLogin("github", "")
	if err != nil || !a.owns(user.WorkspaceID) || user.ID != "owner" {
		t.Fatalf("login: %v", err)
	}
	if _, err := a.SocialLogin("github", "wrong"); err == nil {
		t.Fatal("linked another owner")
	}
	if _, err := a.SocialLogin("github", "owner"); err != nil || !a.owns(user.WorkspaceID) || calls.Load() != 2 {
		t.Fatalf("link: %v", err)
	}
	if err := a.UnlinkLoginMethod("wrong", "remove"); err == nil {
		t.Fatal("removed another owner's login method")
	}

	waiting := make(chan struct{})
	a.openBrowser = func(string) error { close(waiting); return nil }
	result := make(chan error, 1)
	go func() { _, err := a.SocialLogin("github", "owner"); result <- err }()
	select {
	case <-waiting:
	case <-time.After(3 * time.Second):
		t.Fatal("browser was not launched")
	}
	if _, err := a.SocialLogin("github", "owner"); err == nil {
		t.Fatal("second attempt created")
	}
	a.CancelSocialLogin()
	select {
	case err := <-result:
		if err == nil || calls.Load() != 2 {
			t.Fatal("cancelled link was exchanged")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("cancel did not release listener")
	}
	if err := a.client.UnlinkMethod(t.Context(), service.URL, "stale-owner", "remove"); err == nil {
		t.Fatal("accepted a stored session belonging to another owner")
	}
	if ok, _ := store.Has(context.Background(), "account/session/"+service.URL); !ok {
		t.Fatal("lost original session")
	}
}

func TestUnlinkSurvivesFailedRefresh(t *testing.T) {
	var writes, reads atomic.Int32
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "session=active" {
			t.Error("missing owner session")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "GET /api/auth/get-session":
			fmt.Fprint(w, `{"user":{"id":"owner"}}`)
		case "POST /api/auth/methods/unlink":
			var in struct{ ID string }
			if json.NewDecoder(r.Body).Decode(&in) != nil || in.ID != "link-id" {
				t.Error("wrong login method")
			}
			writes.Add(1)
			fmt.Fprint(w, `{"removed":true}`)
		case "GET /api/auth/methods":
			if reads.Add(1) == 1 {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			fmt.Fprint(w, `{"password":true,"accounts":[]}`)
		default:
			t.Error("unexpected request")
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer service.Close()
	store := provider.NewMemoryCredentialStore()
	if err := store.Put(t.Context(), "account/session/"+service.URL, "session=active"); err != nil {
		t.Fatal(err)
	}
	a := &Account{client: account.NewClient(store, service.Client()), baseURL: service.URL}
	owner := preferenceOwner(service.URL, "owner")
	a.active.Store(&owner)
	if err := a.UnlinkLoginMethod("owner", "link-id"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.LoginMethods("owner"); err == nil {
		t.Fatal("refresh should fail separately from the confirmed unlink")
	}
	methods, err := a.LoginMethods("owner")
	if err != nil || !methods.Password || len(methods.Accounts) != 0 || writes.Load() != 1 || reads.Load() != 2 {
		t.Fatal("retry must only read the current login methods")
	}
}
