package account

import (
	"context"
	"errors"
	"kipivo.local/desktop/internal/provider"
	"net/http"
	"net/http/httptest"
	"testing"
)

type failingCredentials struct {
	*provider.MemoryCredentialStore
	fail bool
}

func (s *failingCredentials) Delete(ctx context.Context, ref string) error {
	if s.fail {
		return errors.New("denied")
	}
	return s.MemoryCredentialStore.Delete(ctx, ref)
}
func TestSignOutRecovery(t *testing.T) {
	for _, remote := range []bool{true, false} {
		for _, local := range []bool{true, false} {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/auth/sign-out" {
					t.Error("unexpected session restoration")
				}
				if !remote {
					w.WriteHeader(503)
					return
				}
				w.Write([]byte(`{"success":true}`))
			}))
			defer srv.Close()
			ctx := context.Background()
			store := &failingCredentials{provider.NewMemoryCredentialStore(), !local}
			ref := cookieRef(srv.URL)
			store.Put(ctx, ref, "test=one")
			dir := t.TempDir()
			result, err := NewProfileClient(store, dir).SignOut(ctx, srv.URL)
			if err != nil || result.LocalRemoved != local || result.RemoteRevoked != remote {
				t.Fatal(result, err)
			}
			next := NewProfileClient(store, dir)
			if u, err := next.Session(ctx, srv.URL); err != nil || u != nil {
				t.Fatal("restored stale session")
			}
			if pending, _ := next.CleanupPending(srv.URL); pending == local {
				t.Fatal("incorrect cleanup marker")
			}
			store.fail = false
			if err := next.RetryCleanup(ctx, srv.URL); err != nil {
				t.Fatal(err)
			}
			store.Put(ctx, ref, "test=two")
			next.RetryCleanup(ctx, srv.URL)
			if ok, _ := store.Has(ctx, ref); !ok {
				t.Fatal("stale retry deleted next account")
			}
		}
	}
}
