package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/egoist/mygo"
	"kipivo.local/desktop/internal/account"
	"kipivo.local/desktop/internal/provider"
)

func TestWorkspaceSessionGate(t *testing.T) {
	var revoked, offline, issueCookie atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/auth/sign-in/email", "/api/auth/sign-up/email":
			if issueCookie.Load() {
				http.SetCookie(w, &http.Cookie{Name: "session", Value: "test-session"})
			}
			fmt.Fprint(w, `{"user":{"id":"user-1"}}`)
		case "/api/auth/get-session":
			if offline.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			if revoked.Load() || r.Header.Get("Cookie") != "session=test-session" {
				fmt.Fprint(w, "null")
				return
			}
			fmt.Fprint(w, `{"user":{"id":"user-1"}}`)
		case "/api/auth/sign-out":
			fmt.Fprint(w, `{"success":true}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	a := &Account{client: account.NewClient(provider.NewMemoryCredentialStore(), srv.Client()), baseURL: srv.URL}
	check := func(method string, permitted bool) {
		t.Helper()
		called := false
		_, err := a.requireSession(context.Background(), mygo.CallInfo{Method: method}, func(context.Context) (any, error) {
			called = true
			return nil, nil
		})
		if called != permitted || (err == nil) != permitted {
			t.Fatalf("unexpected gate result for %s", method)
		}
	}
	for _, method := range []string{"Desktop.Info", "Desktop.SetTheme", "Account.Session", "Account.SignIn", "mygo:window.Minimize"} {
		check(method, true)
	}
	for _, method := range []string{"Chat.GetConversation", "Providers.ListProviders", "Bots.ListBots", "Schedules.ListOccurrences", "Permissions.GetDefaultBotWebPermissions", "Other.Unknown"} {
		check(method, false)
	}
	if _, err := a.SignUp(account.SignUpInput{BaseURL: srv.URL, Email: "test@example.invalid", Name: "Tester", Password: "test-password"}); err == nil {
		t.Fatal("registration without a session unlocked the app")
	}
	check("Chat.ListConversations", false)
	input := account.SignInInput{BaseURL: "https://other.invalid", Email: "test@example.invalid", Password: "test-password"}
	if _, err := a.SignIn(input); err == nil {
		t.Fatal("accepted an untrusted origin")
	}
	input.BaseURL = srv.URL
	issueCookie.Store(true)
	if _, err := a.SignIn(input); err != nil {
		t.Fatal(err)
	}
	check("Chat.ListConversations", true)
	offline.Store(true)
	if _, err := a.Session(srv.URL); err == nil {
		t.Fatal("expected transient failure")
	}
	check("Chat.ListConversations", true)
	offline.Store(false)
	revoked.Store(true)
	if user, err := a.Session(srv.URL); err != nil || user != nil {
		t.Fatal("restored revoked session")
	}
	check("Chat.ListConversations", false)
	revoked.Store(false)
	if _, err := a.SignIn(input); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SignOut(srv.URL); err != nil {
		t.Fatal(err)
	}
	check("Chat.ListConversations", false)
}
