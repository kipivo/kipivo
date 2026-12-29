package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo/internal/host"
)

type authFixture struct {
	offline, invalid atomic.Bool
	polls, revokes   atomic.Int32
	hold             chan struct{}
	exchange         chan struct{}
	credentialHold   <-chan chan struct{}
}

func (f *authFixture) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	bad := func() { f.invalid.Store(true); http.Error(w, "{}", 400) }
	if r.Header.Get("Origin") != "tauri://localhost" || r.Header.Get("Cookie") != "" || r.URL.RawQuery != "" {
		bad()
		return
	}
	bearer := r.Header.Get("Authorization")
	switch r.URL.Path {
	case "/api/desktop/web-search/credential":
		if bearer != "Bearer synthetic-bearer" || r.Method != "GET" {
			bad()
			return
		}
		select {
		case release := <-f.credentialHold:
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
		default:
		}
		io.WriteString(w, `{"configured":true,"keyHint":"test"}`)
		return
	case "/api/desktop/web-search":
		var query struct {
			Query string
			Count int
		}
		if bearer != "Bearer synthetic-bearer" || r.Method != "POST" ||
			json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&query) != nil ||
			query.Query != "北京今日天气" || query.Count != 1 {
			bad()
			return
		}
		io.WriteString(w, `{"type":"text","results":[{"title":"测试气象站","url":"https://weather.example.test/beijing","summary":"测试天气晴"}]}`)
		return
	}
	if r.URL.Path == "/api/desktop/preferences" {
		if bearer != "Bearer synthetic-bearer" || (r.Method != "GET" && r.Method != "POST") {
			bad()
			return
		}
		if f.offline.Load() {
			w.WriteHeader(503)
			io.WriteString(w, "{}")
			return
		}
		if r.Method == "POST" {
			var patch map[string]any
			if json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&patch) != nil {
				bad()
				return
			}
		}
		io.WriteString(w, `{"locale":"system","theme":"system","sendKey":"enter","expandTools":false,"terminalFontSize":12,"customInstructions":"","updatedAt":""}`)
		return
	}
	var body map[string]string
	if r.Method == "POST" && json.NewDecoder(io.LimitReader(r.Body, 16384)).Decode(&body) != nil {
		bad()
		return
	}
	switch r.URL.Path {
	case "/api/auth/device/code":
		if bearer != "" || body["client_id"] != "kipivo-desktop" {
			bad()
			return
		}
		w.Header().Set("Set-Cookie", "unused=value; Path=/")
		io.WriteString(w, `{"device_code":"synthetic-device","user_code":"ABCDEFG2","expires_in":60,"interval":1,"verification_uri_complete":"https://ignored.invalid/"}`)
	case "/api/auth/device/token":
		if bearer != "" || body["device_code"] != "synthetic-device" || body["client_id"] != "kipivo-desktop" || body["grant_type"] != "urn:ietf:params:oauth:grant-type:device_code" {
			bad()
			return
		}
		if f.exchange != nil {
			close(f.exchange)
			<-f.hold
		}
		if f.polls.Add(1) == 1 {
			w.WriteHeader(400)
			io.WriteString(w, `{"error":"authorization_pending"}`)
			return
		}
		io.WriteString(w, `{"access_token":"synthetic-bearer"}`)
	case "/api/auth/get-session":
		if bearer != "Bearer synthetic-bearer" || r.Method != "GET" {
			bad()
			return
		}
		if f.offline.Load() {
			w.WriteHeader(503)
			io.WriteString(w, "{}")
			return
		}
		io.WriteString(w, `{"user":{"id":"synthetic-owner","name":"Ada","email":"ada@example.test"}}`)
	case "/api/auth/sign-out":
		if bearer != "Bearer synthetic-bearer" || r.Method != "POST" {
			bad()
			return
		}
		f.revokes.Add(1)
		io.WriteString(w, `{"success":true}`)
	default:
		bad()
	}
}
func TestDeviceAccount(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("SHELL", "/bin/sh")
	f := new(authFixture)
	server := httptest.NewServer(f)
	defer server.Close()
	r, dir := fixtureRuntime(t)
	r.Site = server.URL
	ctx := t.Context()
	h := host.New(r, host.Dialogs{
		Pick: func(context.Context, bool, string) (string, error) { return dir, nil },
		Browse: func(url string) error {
			if url != server.URL+"/device?user_code=ABCDEFG2" {
				t.Error("untrusted destination")
			}
			return nil
		},
		Confirm: func(context.Context, string, string, string, string) bool { return true },
	})
	defer h.Close()
	s, err := h.Open(ctx)
	check(t, err)
	s, err = h.Choose(ctx, s.Revision, "en")
	check(t, err)
	s, err = h.SaveHistory(ctx, s.Revision, true, "en")
	check(t, err)
	s, err = h.Provider(ctx, s.Revision, fixtureProfile("http://127.0.0.1:4010"))
	check(t, err)
	s, err = h.Grant(ctx, s.Revision, host.Grant{Kind: "write", Enabled: true})
	check(t, err)
	shell, err := h.Terminal(ctx, host.TerminalRequest{Revision: s.Revision, Action: "open"})
	check(t, err)
	_, err = h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "pause"})
	check(t, err)
	tasks, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "create", Title: "Guest", Goal: "synthetic guest goal", Provider: s.Active.Source})
	check(t, err)
	action := func(name string) {
		t.Helper()
		s, err = h.Account(ctx, s.Revision, name, "en")
		check(t, err)
		raw, _ := json.Marshal(s)
		for _, private := range []string{"synthetic-device", "synthetic-owner", "synthetic-bearer", "synthetic guest goal"} {
			if strings.Contains(string(raw), private) {
				t.Fatal("credential or foreign data in WebView")
			}
		}
	}
	action("begin")
	if s.Account.Code != "ABCDEFG2" || s.Account.Next <= 0 {
		t.Fatal("missing code")
	}
	action("poll")
	if f.polls.Load() != 0 {
		t.Fatal("polled early")
	}
	for i := 0; i < 2; i++ {
		time.Sleep(time.Until(time.UnixMilli(s.Account.Next)) + 10*time.Millisecond)
		action("poll")
	}
	if s.Account.Status != "signedIn" || s.Account.Email != "ada@example.test" || s.Project != "" || s.AllowWrite || s.History || s.Account.Code != "" {
		t.Fatal("account switch failed")
	}
	if _, err := h.Terminal(ctx, host.TerminalRequest{ID: shell.ID, Action: "read"}); err == nil {
		t.Fatal("shell survived account switch")
	}
	if view, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "list"}); err != nil || len(view.Items) > 0 {
		t.Fatal("guest queue leaked")
	}
	if _, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "delete", ID: tasks.Selected}); err == nil {
		t.Fatal("guest result was reachable")
	}
	if _, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "pause"}); err == nil {
		t.Fatal("could stop other owner's tasks")
	}
	tokens, _ := filepath.Glob(filepath.Join(r.Profile, "sessions", "*.token"))
	if len(tokens) != 1 {
		t.Fatal("missing private session")
	}
	info, err := os.Stat(tokens[0])
	check(t, err)
	if info.Mode().Perm() != 0600 {
		t.Fatal("token permissions")
	}
	h.Close()
	s, err = h.Open(ctx)
	check(t, err)
	if s.Account.Status != "signedIn" || s.History {
		t.Fatal("account did not restore")
	}
	f.offline.Store(true)
	action("refresh")
	if s.Account.Status != "signedIn" || s.Account.Note != "retry" {
		t.Fatal("lost a verified workspace on network failure")
	}
	h.Close()
	other := host.New(r, host.Dialogs{Confirm: func(context.Context, string, string, string, string) bool { return true }})
	h = other
	defer h.Close()
	s, err = h.Open(ctx)
	check(t, err)
	if s.Account.Status != "offline" || s.History || !s.WebSearchDisabled {
		t.Fatal("unverified session offered history or web search")
	}
	if _, err := h.SaveHistory(ctx, s.Revision, true, "en"); err == nil {
		t.Fatal("unverified history")
	}
	if _, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "list"}); err == nil {
		t.Fatal("unverified queue")
	}
	f.offline.Store(false)
	action("refresh")
	if s.Account.Status != "signedIn" || s.WebSearchDisabled {
		t.Fatal("did not recover the verified session and web search")
	}
	action("signout")
	if !s.History || s.Account.Status != "guest" || f.revokes.Load() != 1 || f.invalid.Load() {
		t.Fatal("guest restore or API contract")
	}
	if _, err := os.Stat(tokens[0]); !os.IsNotExist(err) {
		t.Fatal("credential retained")
	}
	_, err = h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "cancel", ID: tasks.Selected})
	check(t, err)
}
func TestLateLoginIsRevoked(t *testing.T) {
	f := &authFixture{hold: make(chan struct{}), exchange: make(chan struct{})}
	f.polls.Store(1)
	server := httptest.NewServer(f)
	defer server.Close()
	r, dir := fixtureRuntime(t)
	r.Site = server.URL
	h, s := testHost(t, r, dir, true)
	s, err := h.Account(t.Context(), s.Revision, "begin", "en")
	check(t, err)
	time.Sleep(time.Until(time.UnixMilli(s.Account.Next)) + 10*time.Millisecond)
	done := make(chan bool, 1)
	go func() {
		next, err := h.Account(t.Context(), s.Revision, "poll", "en")
		done <- err == nil && next.Account.Status == "guest" && next.Account.Code == ""
	}()
	select {
	case <-f.exchange:
	case <-time.After(3 * time.Second):
		close(f.hold)
		t.Fatal("no exchange")
	}
	canceled := h.CancelLogin(s.Account.Code)
	close(f.hold)
	if !<-done || !canceled || f.revokes.Load() != 1 {
		t.Fatal("late token not revoked")
	}
}
