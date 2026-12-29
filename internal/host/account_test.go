package host

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestCloseDuringDeviceCodeRequest(t *testing.T) {
	h := reviewHost(t)
	issuing, release := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(issuing)
		<-release
		io.WriteString(w, `{"device_code":"synthetic","user_code":"ABCDEFG2","expires_in":60,"interval":1}`)
	}))
	defer server.Close()
	h.auth.site = issuer(server.URL)
	visited := false
	h.auth.dialogs.Browse = func(string) error { visited = true; return nil }
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := h.Account(ctx, h.space.version, "begin", "en"); done <- err }()
	select {
	case <-issuing:
	case err := <-done:
		close(release)
		t.Fatalf("login failed before issuing a code: %v", err)
	case <-ctx.Done():
		close(release)
		t.Fatal("no login request")
	}
	closed := make(chan struct{})
	go func() { h.Close(); close(closed) }()
	// Close invalidates in-flight logins before waiting for the workspace.
	for !h.turns.busy() && ctx.Err() == nil {
		time.Sleep(time.Millisecond)
	}
	close(release)
	err := <-done
	<-closed
	if ctx.Err() != nil || err != errGone || visited || h.auth.flow.Load() != nil {
		t.Fatalf("late login survived close: error=%v visited=%t", err, visited)
	}
}

func TestCanceledLoginRevokesLateToken(t *testing.T) {
	for _, stage := range []string{"/api/auth/device/token", "/api/auth/get-session"} {
		t.Run(stage, func(t *testing.T) {
			h := reviewHost(t)
			flow := &deviceFlow{id: "fixture", code: "ABCDEFG2", expires: time.Now().Add(time.Minute)}
			h.auth.flow.Store(flow)
			var revoked atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == stage && !h.CancelLogin(flow.code) {
					t.Error("login was no longer cancellable")
				}
				switch r.URL.Path {
				case "/api/auth/device/token":
					io.WriteString(w, `{"access_token":"synthetic"}`)
				case "/api/auth/get-session":
					if stage != r.URL.Path {
						t.Error("verified a token after cancellation")
					}
					io.WriteString(w, `{"user":{"id":"fixture","name":"test","email":"test@example.test"}}`)
				case "/api/auth/sign-out":
					if r.Header.Get("Authorization") != "Bearer synthetic" {
						t.Error("revoked the wrong session")
					}
					revoked.Add(1)
					io.WriteString(w, `{"success":true}`)
				default:
					t.Error("unexpected request")
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer server.Close()
			h.auth.site = issuer(server.URL)
			if _, err := h.Account(t.Context(), h.space.version, "poll", "en"); err != nil {
				t.Fatal(err)
			}
			token, err := h.auth.readToken()
			if err != nil || token != "" || h.auth.public().Status != accountLocal || h.auth.flow.Load() != nil || revoked.Load() != 1 {
				t.Fatal("a canceled login must discard and revoke its token exactly once")
			}
		})
	}
}
