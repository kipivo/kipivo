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

	"kipivo/internal/desktop"
	"kipivo/internal/host"
)

type authFixture struct {
	offline, invalid, revoked atomic.Bool
	polls, revokes            atomic.Int32
	preferenceWrites          atomic.Int32
	hold                      chan struct{}
	exchange                  chan struct{}
	credentialHold            <-chan chan struct{}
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
			f.preferenceWrites.Add(1)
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
		if f.revoked.Load() {
			w.WriteHeader(http.StatusUnauthorized)
			io.WriteString(w, `{"code":"INVALID_DESKTOP_SESSION"}`)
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

func TestDesktopIdentityChoice(t *testing.T) {
	r, dir := fixtureRuntime(t)
	r.Site = "" // A local profile works without a configured account service.
	ctx := t.Context()
	d := Desktop{session: desktop.NewSession(r, host.Dialogs{
		Pick: func(context.Context, bool, string) (string, error) {
			t.Error("project picker opened before identity selection")
			return dir, nil
		},
		Confirm: func(context.Context, string, string, string, string) bool {
			t.Error("workspace prompt opened before identity selection")
			return false
		},
	})}
	defer d.session.Close()
	initial, err := d.Open(ctx)
	check(t, err)
	if initial.Account.Status != "setup" || initial.Account.Origin != "" || initial.History || len(initial.Recent) != 0 {
		t.Fatal("fresh launch should wait for identity selection")
	}
	rev := initial.Revision
	// Verify both read and write paths at the WebView boundary. Merely
	// hiding workspace controls cannot protect the pre-selection window.
	blocked := func(operation string, err error) {
		t.Helper()
		if err == nil || err.Error() != "ACCOUNT_UNAVAILABLE" {
			t.Errorf("%s was not blocked by identity selection", operation)
		}
	}
	_, err = d.ChooseProject(ctx, rev, "en", false)
	blocked("project", err)
	_, err = d.LocalTools(rev)
	blocked("tools", err)
	_, err = d.DataSummary(ctx, rev)
	blocked("data summary", err)
	_, err = d.SearchChats(rev, "sample")
	blocked("chat search", err)
	_, err = d.SaveHistory(ctx, rev, true, "en")
	blocked("history", err)
	_, err = d.Tasks(ctx, rev, host.TaskRequest{Action: "list"})
	blocked("tasks", err)
	watch, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	_, err = d.WatchTasks(watch, rev, "")
	blocked("task subscription", err)
	_, err = d.Terminal(ctx, host.TerminalRequest{Action: "open", Revision: rev})
	blocked("terminal", err)
	_, err = d.Configure(ctx, rev, fixtureProfile("http://127.0.0.1:4010"))
	blocked("models", err)
	local, err := d.Account(ctx, rev, "local", "en")
	check(t, err)
	if local.Account.Status != "local" || local.History || len(local.Profiles) != 0 || local.Account.Epoch == initial.Account.Epoch {
		t.Fatal("expected a new, private local profile")
	}
	if _, err := d.ChooseProject(ctx, rev, "en", false); err == nil || err.Error() != "SESSION_CHANGED" {
		t.Fatal("accepted a stale request from the setup screen")
	}
	reopened, err := d.Open(ctx)
	check(t, err)
	if reopened.Account.Status != "local" || reopened.History {
		t.Fatal("reopening changed the selected identity or opted into history")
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
	s := openLocalProject(t, ctx, h)
	const localInstructions = "Local profile only"
	settings := s.Settings
	settings.CustomInstructions = localInstructions
	s, err := h.SaveSettings(ctx, s.Revision, settings)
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
	tasks, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "create", Title: "Local", Goal: "synthetic local goal", Provider: s.Active.Source})
	check(t, err)
	action := func(name string) {
		t.Helper()
		s, err = h.Account(ctx, s.Revision, name, "en")
		check(t, err)
		raw, _ := json.Marshal(s)
		for _, private := range []string{"synthetic-device", "synthetic-owner", "synthetic-bearer", "synthetic local goal"} {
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
	if s.Settings.CustomInstructions != "" || f.preferenceWrites.Load() != 0 {
		t.Fatal("signing in copied local settings to the account")
	}
	settings = s.Settings
	settings.CustomInstructions = "Account only"
	s, err = h.SaveSettings(ctx, s.Revision, settings)
	check(t, err)
	if f.preferenceWrites.Load() != 1 {
		t.Fatal("account preferences were not saved")
	}
	if _, err := h.Terminal(ctx, host.TerminalRequest{ID: shell.ID, Action: "read"}); err == nil {
		t.Fatal("shell survived account switch")
	}
	if view, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "list"}); err != nil || len(view.Items) > 0 {
		t.Fatal("local queue leaked")
	}
	if _, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "delete", ID: tasks.Selected}); err == nil {
		t.Fatal("local result was reachable")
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
	if s.Account.Status != "signedIn" || s.History || s.Settings.CustomInstructions != "Account only" {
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
	if s.Account.Status != "offline" || s.History || !s.WebSearchDisabled || s.Settings.CustomInstructions != "" {
		t.Fatal("unverified session offered history, instructions or web search")
	}
	if _, err := h.SaveHistory(ctx, s.Revision, true, "en"); err == nil {
		t.Fatal("unverified history")
	}
	if _, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "list"}); err == nil {
		t.Fatal("unverified queue")
	}
	if _, err := h.Account(ctx, s.Revision, "local", "en"); err == nil {
		t.Fatal("an unverified session must be resolved or signed out before switching profiles")
	}
	f.offline.Store(false)
	action("refresh")
	if s.Account.Status != "signedIn" || s.WebSearchDisabled {
		t.Fatal("did not recover the verified session and web search")
	}
	action("signout")
	if s.Account.Status != "setup" || s.History || len(s.Profiles) > 0 || s.Settings.CustomInstructions != "" || f.revokes.Load() != 1 || f.invalid.Load() {
		t.Fatal("sign-out should require an explicit identity choice")
	}
	if _, err := os.Stat(tokens[0]); !os.IsNotExist(err) {
		t.Fatal("credential retained")
	}
	s, err = h.Open(ctx)
	check(t, err)
	if s.Account.Status != "setup" || h.TrayStatus().TasksTotal != 0 {
		t.Fatal("reopening after sign-out exposed another profile")
	}
	action("local")
	if s.Account.Status != "local" || !s.History || len(s.Profiles) != 1 || s.Settings.CustomInstructions != localInstructions {
		t.Fatal("local profile did not retain its history, model and instructions")
	}
	_, err = h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "cancel", ID: tasks.Selected})
	check(t, err)
}

func TestDeviceAccountLocalTransfers(t *testing.T) {
	r, dir := fixtureRuntime(t)
	f := new(authFixture)
	f.polls.Store(1) // Approve the first exchange.
	server := httptest.NewServer(f)
	defer server.Close()
	r.Site = server.URL
	model := fakeProvider(t, "readOnly")
	defer model.Close()
	ctx := t.Context()
	consent := false
	prompts := make(map[string]int)
	h := host.New(r, host.Dialogs{
		Pick:   func(context.Context, bool, string) (string, error) { return dir, nil },
		Browse: func(string) error { return nil },
		Confirm: func(_ context.Context, kind, locale, path, extra string) bool {
			switch kind {
			case "import-history", "move-tasks":
				prompts[kind]++
				if locale != "en" || path != server.URL || extra != "ada@example.test" {
					t.Error("transfer prompt omitted the destination account or issuer")
					return false
				}
				return consent
			default:
				return true
			}
		},
	})
	defer h.Close()
	s := openLocalProject(t, ctx, h)
	s, err := h.Provider(ctx, s.Revision, fixtureProfile(model.URL))
	check(t, err)
	s, err = h.SaveHistory(ctx, s.Revision, true, "en")
	check(t, err)
	s, err = h.Send(ctx, host.TurnRequest{Revision: s.Revision, Question: "Local chat", Locale: "en"}, nil)
	check(t, err)
	_, err = h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "template-save", Title: "Notes", Goal: "Read notes"})
	check(t, err)
	if _, err := h.Account(ctx, s.Revision, "moveTasks", "en"); err == nil {
		t.Fatal("transfer without a signed-in destination")
	}
	templates := func() []host.TaskTemplate {
		t.Helper()
		view, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "list"})
		check(t, err)
		return view.Templates
	}
	account := func(action string) {
		t.Helper()
		s, err = h.Account(ctx, s.Revision, action, "en")
		check(t, err)
	}
	account("begin")
	time.Sleep(time.Until(time.UnixMilli(s.Account.Next)) + 10*time.Millisecond)
	account("poll")
	untouched := func() {
		t.Helper()
		if s.Account.Status != "signedIn" || !s.Account.HasLocalHistory || !s.Account.HasLocalTasks ||
			s.History || len(s.Recent) != 0 || len(s.Messages) != 0 || len(templates()) != 0 {
			t.Fatal("local data should be available by opt-in only")
		}
	}
	untouched()
	if len(prompts) != 0 {
		t.Fatal("automatic transfer prompt on sign-in")
	}
	account("importHistory")
	account("moveTasks")
	untouched()
	if prompts["import-history"] != 1 || prompts["move-tasks"] != 1 {
		t.Fatal("expected separate native confirmations")
	}
	consent = true
	account("importHistory")
	if !s.History || len(s.Recent) != 1 || s.Project != "" || s.Account.HasLocalHistory ||
		len(templates()) != 0 || !s.Account.HasLocalTasks {
		t.Fatal("history import should not open a project or move tasks")
	}
	account("moveTasks")
	if items := templates(); len(items) != 1 || items[0].Title != "Notes" || s.Account.HasLocalTasks {
		t.Fatal("expected the template to move to the signed-in profile")
	}
	if prompts["import-history"] != 2 || prompts["move-tasks"] != 2 {
		t.Fatal("consent must be requested again after declining")
	}
	s, err = h.Open(ctx)
	check(t, err)
	if s.Account.Status != "signedIn" || !s.History || len(s.Recent) != 1 || len(templates()) != 1 {
		t.Fatal("missing transferred data after reopening")
	}
	s, err = h.SaveHistory(ctx, s.Revision, false, "en")
	check(t, err)
	if s.History || !s.Account.HasLocalHistory || s.Account.HasLocalTasks || len(templates()) != 1 {
		t.Fatal("deleting the account copy must offer the local originals again without touching tasks")
	}
	f.revoked.Store(true)
	account("refresh")
	if s.Account.Status != "setup" || s.Account.Note != "revoked" || s.History || len(s.Recent) != 0 ||
		s.Account.HasLocalHistory || s.Account.HasLocalTasks || f.invalid.Load() {
		t.Fatal("a revoked session should return to identity selection without profile data")
	}
	if _, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "list"}); err == nil || err.Error() != "ACCOUNT_UNAVAILABLE" {
		t.Fatal("task list remained accessible after revocation")
	}
	if _, err := h.Account(ctx, s.Revision, "importHistory", "en"); err == nil || prompts["import-history"] != 2 {
		t.Fatal("history transfer remained available after revocation")
	}
	account("local")
	if s.Account.Status != "local" || !s.History || len(s.Recent) != 1 || len(templates()) != 0 {
		t.Fatal("expected original local history but no duplicate template")
	}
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
		done <- err == nil && next.Account.Status == "local" && next.Account.Code == ""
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
