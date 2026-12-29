package host

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestImportRechecksRecipientAndProtectsPrivateChats(t *testing.T) {
	for _, scenario := range []string{"private", "offline", "revoked", "other-user", "other-window", "replaced-local", "canceled"} {
		t.Run(scenario, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			var confirmed atomic.Bool
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/desktop/preferences" && r.Method == http.MethodGet {
					io.WriteString(w, `{}`)
					return
				}
				if r.URL.Path != "/api/auth/get-session" || r.Header.Get("Authorization") != "Bearer synthetic" {
					t.Error("unexpected request")
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				if confirmed.Load() {
					switch scenario {
					case "offline":
						w.WriteHeader(http.StatusServiceUnavailable)
						return
					case "revoked":
						io.WriteString(w, `null`)
						return
					case "other-user":
						io.WriteString(w, `{"user":{"id":"different","name":"Other","email":"other@example.test"}}`)
						return
					}
				}
				io.WriteString(w, `{"user":{"id":"fixture","name":"Test","email":"test@example.test"}}`)
			}))
			defer server.Close()
			h := reviewHost(t)
			h.auth.site = issuer(server.URL)
			if err := h.auth.replaceToken("", "synthetic"); err != nil {
				t.Fatal(err)
			}
			source := transferHistoryStore(t, h, legacyLocalOwner, savedProject{
				projectRef: h.space.folder.reference(), Chats: []savedChat{{Messages: []Exchange{{Answer: "saved locally"}}}},
			})
			s, err := h.Open(ctx)
			if err != nil || s.Account.Status != accountSignedIn || !s.Account.HasLocalHistory || s.History {
				t.Fatal("legacy history must be available for explicit import only", err)
			}
			target := transferHistoryStore(t, h, h.auth.owner())
			if scenario == "private" {
				h.space.current.messages = []Exchange{{Answer: "private"}}
			}
			h.dialogs.Confirm = func(context.Context, string, string, string, string) bool {
				confirmed.Store(true)
				switch scenario {
				case "other-window":
					if err := h.auth.replaceToken("synthetic", "new-session"); err != nil {
						t.Fatal(err)
					}
				case "replaced-local":
					if err := h.auth.saveLocal(localIdentity{ID: randomID()}); err != nil {
						t.Fatal(err)
					}
				case "canceled":
					cancel()
				}
				return true
			}
			next, err := h.Account(ctx, s.Revision, "importHistory", "en")
			switch scenario {
			case "private":
				if confirmed.Load() || err == nil || err.Error() != "HISTORY_PRIVATE_CHATS" || !h.space.hasMessages() {
					t.Fatal("private chats must block import before confirmation", err)
				}
			case "revoked":
				if err != nil || next.Account.Status != accountSetup || next.Account.Note != "revoked" || h.taskWindow != nil || next.Account.HasLocalHistory {
					t.Fatal("revocation did not withdraw the workspace", err)
				}
			case "offline", "other-user":
				if err != errAccount {
					t.Fatal("could not verify the original recipient", err)
				}
			default:
				if err != errGone {
					t.Fatal("changed identity or cancellation did not stop import", err)
				}
			}
			if prior, err := source.load(); err != nil || !prior.enabled || len(prior.Projects) != 1 {
				t.Fatal("unsuccessful import damaged source", err)
			}
			if dst, err := target.load(); err != nil || dst.enabled || h.space.history.enabled {
				t.Fatal("unsuccessful import wrote history", err)
			}
		})
	}
}
