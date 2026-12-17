//go:build darwin || linux

package localrpc

import (
	"bufio"
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPrivateSingleOwner(t *testing.T) {
	root := t.TempDir()
	ctx, stop := context.WithTimeout(t.Context(), 8*time.Second)
	defer stop()
	dir := directory(root)
	if !strings.HasPrefix(dir, root) {
		defer os.RemoveAll(dir)
	}
	ready := make(chan struct{})
	done := make(chan error, 1)
	handler := func(_ context.Context, req Request) (any, error) {
		if req.Method == "status" {
			return Status{Version: "test"}, nil
		}
		return nil, errors.New("sensitive detail")
	}
	go func() { done <- Serve(ctx, root, handler, func() { close(ready) }) }()
	select {
	case err := <-done:
		t.Fatal(err)
	case <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	fi, err := os.Lstat(filepath.Join(dir, "daemon.sock"))
	if err != nil || fi.Mode().Perm() != 0600 || !private(dir) {
		t.Fatal("socket access", err)
	}
	if err := Serve(ctx, root, handler, nil); err == nil {
		t.Fatal("second server acquired socket")
	}
	if s, err := Inspect(ctx, root); err != nil || s.Version != "test" {
		t.Fatal("handshake failed", err)
	}
	// Reject obsolete and ambiguous requests before dispatch.
	for _, request := range []string{
		`{"Protocol":2,"Method":"Chat.CreateConversation"}`,
		`{"Protocol":3,"Method":"Chat.SubmitTaskAttempt"}`,
		`{"Protocol":4,"Method":"Schedules.CreateSchedule"}`,
		`{"Protocol":5,"Method":"status","Method":"stop"}`,
		`{"Protocol":5,"Method":"status","method":"stop"}`,
		`{"Protocol":5,"Method":"status","extra":true}`,
		`{"Protocol":5,"Method":"status"}{}`,
	} {
		conn, err := net.DialTimeout("unix", filepath.Join(dir, "daemon.sock"), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://localhost/rpc", strings.NewReader(request))
		if err != nil {
			t.Fatal(err)
		}
		if err := conn.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
			t.Fatal(err)
		}
		if err := req.Write(conn); err != nil {
			t.Fatal(err)
		}
		res, err := http.ReadResponse(bufio.NewReader(conn), req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		conn.Close()
		if res.StatusCode != http.StatusBadRequest {
			t.Errorf("invalid request accepted: %s", request)
		}
	}
	if _, err := Call(ctx, root, "", "invalid"); err == nil || strings.Contains(err.Error(), "sensitive") {
		t.Fatal("error disclosure")
	}
	stop()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(dir, "daemon.sock")); !os.IsNotExist(err) {
		t.Fatal("stale socket")
	}
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if _, _, err := listen(dir); err == nil {
		t.Fatal("shared socket directory accepted")
	}
}

func TestIncompatibleDaemonIsNotAbsent(t *testing.T) {
	root := t.TempDir()
	dir := directory(root)
	if !strings.HasPrefix(dir, root) {
		defer os.RemoveAll(dir)
	}
	l, release, err := listen(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
	}), ReadHeaderTimeout: time.Second}
	done := make(chan error, 1)
	go func() { done <- srv.Serve(l) }()
	defer func() {
		srv.Close()
		if err := <-done; !errors.Is(err, http.ErrServerClosed) {
			t.Error(err)
		}
	}()
	if _, err := Inspect(t.Context(), root); !errors.Is(err, ErrIncompatible) {
		t.Fatal("failed handshake treated as absent", err)
	}
}
