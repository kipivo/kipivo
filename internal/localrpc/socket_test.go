//go:build darwin || linux

package localrpc

import (
	"context"
	"errors"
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
