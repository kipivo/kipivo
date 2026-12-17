package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/egoist/mygo"
	"kipivo.local/kipivo/internal/account"
	"kipivo.local/kipivo/internal/provider"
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
	a := testHost(t)
	a.client = account.NewClient(provider.NewMemoryCredentialStore(), srv.Client())
	a.baseURL = srv.URL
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
	for _, method := range []string{
		"Chat.StartRun", "Chat.ReadRunPage", "Chat.Query", "Chat.Invoke", "Chat.ResolveToolApproval", "Chat.BulkDeleteConversations",
		"Tasks.Query", "Tasks.Invoke", "Tasks.PreviewAttempt", "Tasks.SubmitAttempt", "Tasks.PreviewRestore", "Tasks.RestorePlan",
		"Providers.ListProviders", "Bots.ListBots", "Schedules.Query", "Schedules.Invoke", "Automations.InboxPage", "Automations.Invoke",
		"Bots.SetBotWebPermission", "Other.Unknown",
	} {
		check(method, false)
	}
	if _, err := a.SignUp(account.SignUpInput{BaseURL: srv.URL, Email: "test@example.invalid", Name: "Tester", Password: "test-password"}); err == nil {
		t.Fatal("registration without a session unlocked the app")
	}
	check("Chat.Query", false)
	input := account.SignInInput{BaseURL: "https://other.invalid", Email: "test@example.invalid", Password: "test-password"}
	if _, err := a.SignIn(input); err == nil {
		t.Fatal("accepted an untrusted origin")
	}
	input.BaseURL = srv.URL
	issueCookie.Store(true)
	if _, err := a.SignIn(input); err != nil {
		t.Fatal(err)
	}
	check("Chat.Query", true)
	check("Automations.Invoke", true)
	check("Tasks.Query", true)
	check("Tasks.Invoke", true)
	offline.Store(true)
	if _, err := a.Session(srv.URL); err == nil {
		t.Fatal("expected transient failure")
	}
	check("Chat.Query", true)
	offline.Store(false)
	revoked.Store(true)
	if user, err := a.Session(srv.URL); err != nil || user != nil {
		t.Fatal("restored revoked session")
	}
	check("Chat.Query", false)
	check("Automations.Invoke", false)
	revoked.Store(false)
	if _, err := a.SignIn(input); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SignOut(srv.URL); err != nil {
		t.Fatal(err)
	}
	check("Chat.Query", false)
}

func TestEmailActionsAreBoundToHostAndNeverUnlock(t *testing.T) {
	var requests atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Header.Get("Cookie") != "" {
			t.Error("unexpected session cookie")
		}
		switch r.URL.Path {
		case "/api/auth/capabilities":
			fmt.Fprint(w, `{"emailCodes":true}`)
		case "/api/auth/email-otp/verify-email":
			fmt.Fprint(w, `{"status":true}`)
		case "/api/auth/email-otp/request-password-reset", "/api/auth/email-otp/reset-password", "/api/auth/email-otp/send-verification-otp":
			fmt.Fprint(w, `{"success":true}`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	a := &Account{client: account.NewClient(provider.NewMemoryCredentialStore(), s.Client()), baseURL: s.URL}
	if features, err := a.AuthCapabilities(); !features.EmailCodes || err != nil {
		t.Fatal(err)
	}
	in := account.EmailCodeInput{Email: "test@example.invalid", Code: "123456", Password: "example-pass"}
	for _, action := range []string{"request-reset", "request-verification", "verify", "reset"} {
		in.Action = action
		if err := a.EmailCode(in); err != nil {
			t.Fatal(err)
		}
	}
	in.Action = "sign-in"
	if a.EmailCode(in) == nil || requests.Load() != 5 || a.active.Load() != nil {
		t.Fatal("invalid recovery action or unintended session")
	}
}
