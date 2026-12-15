package main

import (
	"context"
	"errors"
	"runtime"
	"testing"

	"github.com/egoist/mygo"
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/storage/sqlite"
)

func TestDesktopInfo(t *testing.T) {
	mygo.App.SetVersion("1.2.3")
	t.Cleanup(func() { mygo.App.SetVersion("") })
	got := (Desktop{}).Info()
	if got.Version != "1.2.3" || got.Platform != runtime.GOOS || got.Arch != runtime.GOARCH || got.GoVersion != runtime.Version() {
		t.Fatalf("unexpected desktop metadata: %+v", got)
	}
}

func TestDesktopNativeThemePersistence(t *testing.T) {
	dir := t.TempDir()
	if got := loadNativeTheme(dir); got != mygo.ThemeSystem {
		t.Fatalf("expected default system theme, got %q", got)
	}

	var applied []mygo.ThemeSource
	d := Desktop{
		dataDir: dir,
		applyTheme: func(src mygo.ThemeSource) {
			applied = append(applied, src)
		},
	}

	got, err := d.SetTheme("dark")
	if err != nil || got != "dark" {
		t.Fatalf("SetTheme(dark) failed: got=%q err=%v", got, err)
	}
	if loadNativeTheme(dir) != mygo.ThemeDark {
		t.Fatalf("expected persisted dark theme, got %q", loadNativeTheme(dir))
	}

	got, err = d.SetTheme("invalid-value")
	if err != nil || got != "system" {
		t.Fatalf("SetTheme(invalid) should normalize to system, got=%q err=%v", got, err)
	}
	if len(applied) != 2 || applied[0] != mygo.ThemeDark || applied[1] != mygo.ThemeSystem {
		t.Fatalf("unexpected applied themes: %+v", applied)
	}
}

func TestChatBridgeLifecycle(t *testing.T) {
	ctx := context.Background()
	unready := &Chat{initErr: apperr.New(apperr.CodeStorageUnavailable, "storage.writer_locked")}
	if _, err := unready.ListConversations(chat.ListInput{}); err == nil {
		t.Fatal("expected init error from unready bridge")
	}

	store, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer store.Close()

	bridge := &Chat{service: chat.NewService(store)}
	created, err := bridge.CreateConversation(chat.CreateInput{Title: "Bridge chat"})
	if err != nil {
		t.Fatalf("CreateConversation failed: %v", err)
	}
	listed, err := bridge.ListConversations(chat.ListInput{Limit: 10})
	if err != nil || len(listed.Items) != 1 || listed.Items[0].ID != created.ID {
		t.Fatalf("unexpected list result: %+v (err=%v)", listed, err)
	}
	snap, err := bridge.GetConversation(created.ID)
	if err != nil || snap.Conversation.ID != created.ID {
		t.Fatalf("unexpected snapshot: %+v (err=%v)", snap, err)
	}
	if err := bridge.DeleteConversation(created.ID); err != nil {
		t.Fatalf("DeleteConversation failed: %v", err)
	}
	_, err = bridge.GetConversation(created.ID)
	var appErr *apperr.Error
	if !errors.As(err, &appErr) || appErr.Code != apperr.CodeStorageUnavailable {
		t.Fatalf("expected STORAGE_UNAVAILABLE after delete, got %v", err)
	}
}
