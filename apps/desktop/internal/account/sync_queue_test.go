package account

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"kipivo.local/desktop/internal/provider"
)

func TestTwoProfileOfflineSyncReplayMatrixAndAccountIsolation(t *testing.T) {
	ctx := context.Background()

	type prefRecord struct {
		synced   bool
		theme    string
		revision int
	}
	var (
		mu      sync.Mutex
		records = map[string]*prefRecord{}
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookie := r.Header.Get("Cookie")
		var userID string
		switch cookie {
		case "better-auth.session_token=user_1":
			userID = "user_1"
		case "better-auth.session_token=user_2":
			userID = "user_2"
		default:
			w.WriteHeader(http.StatusUnauthorized)
			return
		}

		mu.Lock()
		defer mu.Unlock()
		rec := records[userID]
		w.Header().Set("Content-Type", "application/json")
		currentJSON := func() map[string]any {
			if rec == nil {
				return map[string]any{"synced": false, "theme": "system", "revision": 0}
			}
			return map[string]any{"synced": rec.synced, "theme": rec.theme, "revision": rec.revision}
		}

		switch r.Method {
		case http.MethodGet:
			_ = json.NewEncoder(w).Encode(currentJSON())
		case http.MethodPut:
			var body struct {
				Theme            string `json:"theme"`
				ExpectedRevision int    `json:"expectedRevision"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			curRev := 0
			if rec != nil {
				curRev = rec.revision
			}
			if body.ExpectedRevision != curRev {
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": "REVISION_CONFLICT", "current": currentJSON()})
				return
			}
			if rec == nil {
				rec = &prefRecord{}
				records[userID] = rec
			}
			rec.synced = true
			rec.theme = body.Theme
			rec.revision++
			_ = json.NewEncoder(w).Encode(currentJSON())
		case http.MethodDelete:
			var body struct {
				ExpectedRevision int `json:"expectedRevision"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if rec == nil || !rec.synced || body.ExpectedRevision != rec.revision {
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": "REVISION_CONFLICT", "current": currentJSON()})
				return
			}
			rec.synced = false
			rec.theme = "system"
			rec.revision++
			_ = json.NewEncoder(w).Encode(currentJSON())
		}
	}))
	defer srv.Close()

	// Two isolated profiles (Profile A and Profile B) signed in as user_1.
	credsA := provider.NewMemoryCredentialStore()
	credsB := provider.NewMemoryCredentialStore()
	_ = credsA.Put(ctx, cookieRef(srv.URL), "better-auth.session_token=user_1")
	_ = credsB.Put(ctx, cookieRef(srv.URL), "better-auth.session_token=user_1")
	clientA := NewClient(credsA, srv.Client())
	clientB := NewClient(credsB, srv.Client())

	dirA := t.TempDir()
	dirB := t.TempDir()
	queueA, err := OpenOfflineSyncQueue(dirA)
	if err != nil {
		t.Fatalf("open queue A: %v", err)
	}
	queueB, err := OpenOfflineSyncQueue(dirB)
	if err != nil {
		t.Fatalf("open queue B: %v", err)
	}

	// Both profiles queue offline edits against revision 0.
	_, _ = queueA.EnqueuePut("user_1", "dark", 0)
	opB, _ := queueB.EnqueuePut("user_1", "light", 0)

	// Profile A flushes first -> succeeds at revision 1 (dark).
	resA, err := queueA.Flush(ctx, clientA, srv.URL, "user_1")
	if err != nil || resA.Applied != 1 || resA.Conflict != nil || resA.Confirmed.Theme != "dark" || resA.Confirmed.Revision != 1 {
		t.Fatalf("unexpected flush A: %+v err=%v", resA, err)
	}

	// Profile B flushes -> surfaces conflict presenting BOTH versions (local=light, server=dark rev 1).
	resB, err := queueB.Flush(ctx, clientB, srv.URL, "user_1")
	if err != nil || resB.Conflict == nil {
		t.Fatalf("expected conflict on flush B, got %+v err=%v", resB, err)
	}
	if resB.Conflict.LocalOp.Theme != "light" || resB.Conflict.ServerState.Theme != "dark" || resB.Conflict.ServerState.Revision != 1 {
		t.Fatalf("unexpected conflict details: %+v", resB.Conflict)
	}

	// User explicitly reconciles Profile B by applying local theme at server revision 1 -> light rev 2.
	reconciled, err := queueB.ResolveConflictApplyLocal(ctx, clientB, srv.URL, "user_1", opB.OperationID, resB.Conflict.ServerState.Revision)
	if err != nil || reconciled.Applied != 1 || reconciled.Confirmed.Theme != "light" || reconciled.Confirmed.Revision != 2 {
		t.Fatalf("expected reconciled light at rev 2, got %+v err=%v", reconciled, err)
	}

	// Queue persistence & account isolation: enqueue op for user_2 on Profile B, switch to user_1 -> user_2 op untouched.
	_, _ = queueB.EnqueuePut("user_2", "dark", 0)
	reopenedB, err := OpenOfflineSyncQueue(dirB)
	if err != nil {
		t.Fatalf("reopen queue B: %v", err)
	}
	if len(reopenedB.Pending("user_1")) != 0 || len(reopenedB.Pending("user_2")) != 1 {
		t.Fatalf("expected user_1=0, user_2=1 pending after reopen")
	}

	// Flush user_2 with user_2 credentials -> advances user_2 to rev 1 without touching user_1.
	creds2 := provider.NewMemoryCredentialStore()
	_ = creds2.Put(ctx, cookieRef(srv.URL), "better-auth.session_token=user_2")
	client2 := NewClient(creds2, srv.Client())
	res2, err := reopenedB.Flush(ctx, client2, srv.URL, "user_2")
	if err != nil || res2.Applied != 1 || res2.Confirmed.Theme != "dark" || res2.Confirmed.Revision != 1 {
		t.Fatalf("unexpected user_2 flush: %+v err=%v", res2, err)
	}

	// Verify user_1 still at light rev 2.
	check1, err := clientA.GetSyncedPreferences(ctx, srv.URL)
	if err != nil || !check1.Synced || check1.Theme != "light" || check1.Revision != 2 {
		t.Fatalf("expected user_1 untouched at light rev 2, got %+v err=%v", check1, err)
	}
}
