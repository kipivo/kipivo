package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

// Run the packaged binary under Xvfb on a private session bus. A second
// invocation must deliver activation to the silent process and load the
// embedded React page, which checks the session again through MyGo.
func TestLinuxLoginAndReopen(t *testing.T) {
	binary := os.Getenv("KIPIVO_TEST_LINUX_APP")
	if binary == "" || os.Getenv("KIPIVO_TEST_SECRET_SERVICE") != "unlocked" {
		t.Skip("requires a packaged Linux app and isolated Secret Service")
	}
	if os.Getenv("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS") != "" {
		t.Fatal("this smoke test requires the default WebKit sandbox")
	}
	root := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", root)
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	// A packaged binary must use the OS store even with a dev launcher's environment.
	t.Setenv("KIPIVO_DEV_STORE", "sqlite")
	t.Setenv("MYGO_ENV", "development")
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()

	cookie := "fixture=" + rand.Text()
	var checks atomic.Int32
	verifying, approve, login := make(chan struct{}), make(chan struct{}), make(chan struct{}, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/auth/get-session":
			if r.Header.Get("Cookie") != cookie {
				t.Error("session cookie was not restored")
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			if checks.Add(1) == 1 {
				close(verifying)
				select {
				case <-approve:
					fmt.Fprint(w, `{"user":{"id":"fixture","email":"owner@example.invalid"}}`)
				case <-r.Context().Done():
				case <-ctx.Done():
				}
				return
			}
			// Revoke before the WebView can unlock the workspace.
			fmt.Fprint(w, "null")
		case "/api/auth/capabilities":
			select {
			case login <- struct{}{}:
			default:
			}
			fmt.Fprint(w, `{"emailCodes":false,"providers":[]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	t.Setenv("KIPIVO_ACCOUNT_URL", server.URL)
	creds := provider.NewOSCredentialStore(storage.DesktopIdentifier + ".account")
	ref := "account/session/" + server.URL
	if err := creds.Put(ctx, ref, cookie); err != nil {
		t.Fatal(err)
	}
	defer creds.Delete(context.Background(), ref)
	cmd := exec.CommandContext(ctx, binary, "--mygo-opened-at-login")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		cancel()
		_ = cmd.Wait()
	}()
	visible := func() bool {
		probe := exec.CommandContext(ctx, "xwininfo", "-name", "Kipivo")
		probe.Env = append(os.Environ(), "LC_ALL=C")
		result, err := probe.Output()
		return err == nil && bytes.Contains(result, []byte("IsViewable"))
	}

	profile := filepath.Join(root, storage.DesktopIdentifier, "profiles", preferenceOwner(server.URL, "fixture"))
	select {
	case <-verifying:
	case <-ctx.Done():
		t.Fatal("no silent session check")
	}
	if _, err := os.Stat(filepath.Dir(profile)); !os.IsNotExist(err) {
		t.Fatal("workspace opened before verification")
	}
	close(approve)
	for {
		if count, err := sqlite.CountConversationsReadOnly(ctx, profile); err == nil && count == 0 {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal("verified workspace never became readable")
		case <-time.After(50 * time.Millisecond):
		}
	}
	if checks.Load() != 1 || len(login) > 0 || visible() {
		t.Fatal("silent startup opened the page")
	}
	if err := exec.CommandContext(ctx, binary).Run(); err != nil {
		t.Fatal("second launch:", err)
	}
	select {
	case <-login:
	case <-ctx.Done():
		t.Fatal("login page failed to load on reopen")
	}
	for !visible() {
		select {
		case <-ctx.Done():
			t.Fatal("login window was not shown")
		case <-time.After(50 * time.Millisecond):
		}
	}
	if checks.Load() < 2 {
		t.Fatal("window did not revalidate the session")
	}
	if has, err := creds.Has(ctx, ref); err != nil || has {
		t.Fatal("revoked session still present")
	}
}
