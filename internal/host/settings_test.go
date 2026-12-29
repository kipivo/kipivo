package host

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func testProfileDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, ".kipivo", "desktop")
}

func TestSettingsPersistenceValidationAndImportReset(t *testing.T) {
	profile := testProfileDir(t)
	confirmed := ""
	h := localTestHost(Runtime{Profile: profile}, Dialogs{
		Confirm: func(_ context.Context, kind, _, _, _ string) bool {
			confirmed = kind
			return true
		},
	})
	h.space.startChat("")
	h.space.sources.profiles = modelProfiles{
		{ID: "11111111-1111-4111-8111-111111111111", Name: "Primary", Model: "gpt-4o"},
		{ID: "22222222-2222-4222-8222-222222222222", Name: "Fast", Model: "gpt-4o-mini"},
	}

	// Reject out-of-range font size and control characters in custom instructions.
	if _, err := h.SaveSettings(context.Background(), h.space.version, UserSettings{
		Locale:           "en",
		Theme:            "dark",
		SendKey:          "enter",
		TerminalFontSize: 99,
	}); err != errInvalid {
		t.Fatalf("expected errInvalid for out-of-range font size, got %v", err)
	}
	if _, err := h.SaveSettings(context.Background(), h.space.version, UserSettings{
		Locale:             "en",
		Theme:              "dark",
		SendKey:            "enter",
		TerminalFontSize:   14,
		CustomInstructions: "bad\x00instruction",
	}); err != errInvalid {
		t.Fatalf("expected errInvalid for NUL byte, got %v", err)
	}
	if _, err := h.SaveSettings(context.Background(), h.space.version, UserSettings{
		Locale:            "en",
		Theme:             "dark",
		SendKey:           "enter",
		TerminalFontSize:  14,
		CommandSearchDirs: []string{"relative/bin"},
	}); err != errInvalid {
		t.Fatalf("expected errInvalid for relative commandSearchDirs, got %v", err)
	}

	extraBin := filepath.Join(filepath.Dir(profile), "tools-bin")
	// Save valid settings.
	state, err := h.SaveSettings(context.Background(), h.space.version, UserSettings{
		Locale:             "zh-CN",
		Theme:              "dark",
		DefaultSource:      "22222222-2222-4222-8222-222222222222",
		SendKey:            "modEnter",
		ExpandTools:        true,
		TerminalFontSize:   15,
		CustomInstructions: "  Keep replies concise.  ",
		CommandSearchDirs:  []string{" " + extraBin + " ", extraBin},
	})
	if err != nil {
		t.Fatalf("SaveSettings failed: %v", err)
	}
	if state.Settings.Locale != "zh-CN" || state.Settings.Theme != "dark" || state.Settings.SendKey != "modEnter" || !state.Settings.ExpandTools || state.Settings.TerminalFontSize != 15 || state.Settings.CustomInstructions != "Keep replies concise." || len(state.Settings.CommandSearchDirs) != 1 || state.Settings.CommandSearchDirs[0] != extraBin {
		t.Fatalf("unexpected saved settings: %+v", state.Settings)
	}
	if state.SettingsSync != "local" {
		t.Fatalf("expected local sync status for guest, got %q", state.SettingsSync)
	}
	if h.space.defaultSourceID() != "22222222-2222-4222-8222-222222222222" {
		t.Fatalf("expected preferred defaultSourceID, got %q", h.space.defaultSourceID())
	}

	// Verify persistence on reload into a new Host instance.
	h2 := localTestHost(Runtime{Profile: profile}, Dialogs{})
	h2.loadLocalSettings()
	if h2.space.settings.Theme != "dark" || h2.space.settings.CustomInstructions != "Keep replies concise." || h2.space.settings.TerminalFontSize != 15 || len(h2.space.settings.CommandSearchDirs) != 1 || h2.space.settings.CommandSearchDirs[0] != extraBin {
		t.Fatalf("reloaded settings mismatch: %+v", h2.space.settings)
	}

	// DataSummary includes sanitized settings export.
	summary, err := h.DataSummary(context.Background(), state.Revision)
	if err != nil {
		t.Fatalf("DataSummary failed: %v", err)
	}
	if summary.ProfileDir != profile || summary.ProvidersCount != 2 || !strings.Contains(summary.SettingsExport, `"theme": "dark"`) {
		t.Fatalf("unexpected data summary: %+v", summary)
	}

	// Reset requires native confirmation and restores defaults.
	state, err = h.ResetSettings(context.Background(), state.Revision, "en")
	if err != nil {
		t.Fatalf("ResetSettings failed: %v", err)
	}
	if confirmed != "reset-settings" {
		t.Fatalf("expected reset-settings confirmation, got %q", confirmed)
	}
	if state.Settings.Theme != "system" || state.Settings.Locale != "system" || state.Settings.TerminalFontSize != 12 || state.Settings.CustomInstructions != "" {
		t.Fatalf("unexpected reset settings: %+v", state.Settings)
	}

	// Import restores exported JSON.
	state, err = h.ImportSettings(context.Background(), state.Revision, summary.SettingsExport)
	if err != nil {
		t.Fatalf("ImportSettings failed: %v", err)
	}
	if state.Settings.Theme != "dark" || state.Settings.SendKey != "modEnter" || state.Settings.CustomInstructions != "Keep replies concise." {
		t.Fatalf("unexpected imported settings: %+v", state.Settings)
	}
}

func TestSettingsCloudSyncPullAndPush(t *testing.T) {
	var mu sync.Mutex
	remote := remotePreferences{
		Locale:             "zh-CN",
		Theme:              "dark",
		SendKey:            "modEnter",
		ExpandTools:        true,
		TerminalFontSize:   16,
		CustomInstructions: "From cloud",
		UpdatedAt:          time.Now().Add(-time.Minute).UTC().Format(time.RFC3339Nano),
	}
	pushCount := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/desktop/preferences" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Origin") != "tauri://localhost" || r.Header.Get("Authorization") != "Bearer desktop_testtoken" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case http.MethodGet:
			_ = json.NewEncoder(w).Encode(remote)
		case http.MethodPost:
			var patch remotePreferences
			if json.NewDecoder(r.Body).Decode(&patch) != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			pushCount++
			patch.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
			remote = patch
			_ = json.NewEncoder(w).Encode(remote)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer server.Close()

	profile := testProfileDir(t)
	h := New(Runtime{Profile: profile, Site: server.URL}, Dialogs{})
	h.space.startChat("")
	h.auth.site = issuer(server.URL)
	h.auth.token = "desktop_testtoken"
	h.auth.accountID = "user-hash"
	h.auth.info.Status = "signedIn"

	// Pull newer remote preferences while preserving desktop-local defaultSource.
	h.space.settings.DefaultSource = sourceCodex
	state, err := h.SyncSettings(context.Background(), h.space.version)
	if err != nil {
		t.Fatalf("SyncSettings pull failed: %v", err)
	}
	if state.SettingsSync != "synced" || state.Settings.Theme != "dark" || state.Settings.CustomInstructions != "From cloud" || state.Settings.DefaultSource != sourceCodex {
		t.Fatalf("unexpected synced state after pull: %+v (%s)", state.Settings, state.SettingsSync)
	}

	// Local edit pushes to server.
	next := state.Settings
	next.Theme = "light"
	next.CustomInstructions = "Updated on desktop"
	state, err = h.SaveSettings(context.Background(), state.Revision, next)
	if err != nil {
		t.Fatalf("SaveSettings push failed: %v", err)
	}
	if state.SettingsSync != "synced" {
		t.Fatalf("expected synced status, got %q", state.SettingsSync)
	}
	mu.Lock()
	defer mu.Unlock()
	if pushCount != 1 || remote.Theme != "light" || remote.CustomInstructions != "Updated on desktop" {
		t.Fatalf("expected remote updated via push, got count=%d remote=%+v", pushCount, remote)
	}
}

func TestClearCompletedTasksOnlyRemovesFinishedForOwner(t *testing.T) {
	profile := testProfileDir(t)
	h := localTestHost(Runtime{Profile: profile}, Dialogs{
		Confirm: func(_ context.Context, kind, _, _, _ string) bool { return kind == "clear-tasks" },
	})
	h.space.startChat("")
	store, err := h.runtime.taskStore()
	if err != nil {
		t.Fatalf("taskStore: %v", err)
	}
	doneID := strings.Repeat("a", 32)
	queuedID := strings.Repeat("b", 32)
	otherID := strings.Repeat("c", 32)
	if err := store.saveAnswer(doneID, "finished answer"); err != nil {
		t.Fatalf("saveAnswer: %v", err)
	}
	if err := store.saveAnswer(otherID, "other owner answer"); err != nil {
		t.Fatalf("saveAnswer other: %v", err)
	}
	err = store.edit(func(q *queue) (bool, error) {
		q.Items = []savedTask{
			{Task: Task{ID: doneID, Status: taskDone}, Owner: "guest"},
			{Task: Task{ID: queuedID, Status: taskQueued}, Owner: "guest"},
			{Task: Task{ID: otherID, Status: taskDone}, Owner: "other-user"},
		}
		return true, nil
	})
	if err != nil {
		t.Fatalf("seed queue: %v", err)
	}

	before, err := h.DataSummary(context.Background(), h.space.version)
	if err != nil {
		t.Fatalf("DataSummary: %v", err)
	}
	if before.TasksTotal != 2 || before.TasksCompleted != 1 {
		t.Fatalf("unexpected task counts before clear: %+v", before)
	}

	state, err := h.ClearCompletedTasks(context.Background(), h.space.version, "en")
	if err != nil {
		t.Fatalf("ClearCompletedTasks: %v", err)
	}
	after, err := h.DataSummary(context.Background(), state.Revision)
	if err != nil {
		t.Fatalf("DataSummary after: %v", err)
	}
	if after.TasksTotal != 1 || after.TasksCompleted != 0 {
		t.Fatalf("unexpected task counts after clear: %+v", after)
	}
	if _, err := os.Stat(filepath.Join(string(store), doneID+".txt")); !os.IsNotExist(err) {
		t.Fatalf("expected completed answer file deleted, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(string(store), otherID+".txt")); err != nil {
		t.Fatalf("expected other owner's answer file preserved, got %v", err)
	}
}
