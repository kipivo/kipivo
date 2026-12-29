package host

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// Low-level fixtures that build a conversation without Open still need an
// explicit owner. Existing queue fixtures use the previous local storage key.
func localTestHost(r Runtime, d Dialogs) *Host {
	h := New(r, d)
	h.auth.installViewer(viewer{owner: legacyLocalOwner}, accountLocal, "", "")
	return h
}

func TestLocalIdentitySelectionIsSharedAcrossWindows(t *testing.T) {
	r := Runtime{Profile: testProfileDir(t)}
	ctx := t.Context()
	windows := []*Host{New(r, Dialogs{}), New(r, Dialogs{})}
	for _, h := range windows {
		t.Cleanup(h.Close)
		s, err := h.Open(ctx)
		if err != nil || s.Account.Status != accountSetup || h.taskWindow != nil || h.auth.owner() != "" {
			t.Fatal("new window selected an identity before consent", err)
		}
	}
	done := make(chan error, len(windows))
	for _, h := range windows {
		go func() {
			_, err := h.Account(ctx, h.space.version, "local", "en")
			done <- err
		}()
	}
	for range windows {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	local, err := windows[0].auth.readLocal()
	if err != nil || !local.Selected || !localIDValid(local.ID) || !validShardName.MatchString(local.owner()) {
		t.Fatal("missing durable local identity", err)
	}
	for _, h := range windows {
		if h.taskWindow == nil || h.taskWindow.owner != local.owner() || h.auth.owner() != local.owner() {
			t.Fatal("two windows on one device diverged")
		}
		raw, err := json.Marshal(h.snapshot())
		if err != nil || bytes.Contains(raw, []byte(local.ID)) || bytes.Contains(raw, []byte(local.owner())) {
			t.Fatal("renderer received a private identity")
		}
		h.Close()
	}
	reopened := New(r, Dialogs{})
	t.Cleanup(reopened.Close)
	if s, err := reopened.Open(ctx); err != nil || s.Account.Status != accountLocal || reopened.auth.owner() != local.owner() || s.History {
		t.Fatal("reopening lost the selection or enabled history", err)
	}
}

func TestLocalIdentityAdoptsPreviousStorageOnlyOnSelection(t *testing.T) {
	for _, source := range []string{"history", "tasks"} {
		t.Run(source, func(t *testing.T) {
			h := New(Runtime{Profile: testProfileDir(t)}, Dialogs{})
			t.Cleanup(h.Close)
			if source == "history" {
				ref := projectRef{Root: t.TempDir(), Key: randomID()}
				transferHistoryStore(t, h, legacyLocalOwner, savedProject{projectRef: ref, Chats: []savedChat{{Messages: []Exchange{{Answer: "prior"}}}}})
			} else {
				store, err := h.runtime.taskStore()
				if err != nil {
					t.Fatal(err)
				}
				if err := store.edit(func(q *queue) (bool, error) {
					q.Items = []savedTask{{Owner: legacyLocalOwner, Task: Task{ID: randomID(), Status: taskDone}}}
					return true, nil
				}); err != nil {
					t.Fatal(err)
				}
			}
			s, err := h.Open(t.Context())
			if err != nil || s.Account.Status != accountSetup || s.History || len(s.Recent) > 0 || h.TrayStatus().TasksTotal != 0 {
				t.Fatal("previous profile was exposed before selection", err)
			}
			s, err = h.Account(t.Context(), s.Revision, "local", "en")
			if err != nil || h.auth.owner() != legacyLocalOwner || s.Account.Status != accountLocal {
				t.Fatal("previous profile was abandoned", err)
			}
			if source == "history" && (!s.History || len(s.Recent) != 1) || source == "tasks" && h.TrayStatus().TasksTotal != 1 {
				t.Fatal("previous data disappeared")
			}
		})
	}
}

func TestIdentityStorageErrorDoesNotResetProfile(t *testing.T) {
	h := New(Runtime{Profile: testProfileDir(t)}, Dialogs{})
	t.Cleanup(h.Close)
	path, err := h.auth.identityPath()
	if err != nil {
		t.Fatal(err)
	}
	corrupt := []byte(`{"id":"broken","selected":true}`)
	if err := atomicFile(path, corrupt); err != nil {
		t.Fatal(err)
	}
	s, err := h.Open(t.Context())
	if err != nil || s.Account.Status != accountOffline || s.Account.Note != "storage" || h.taskWindow != nil {
		t.Fatal("corrupt identity must lock the workbench", err)
	}
	if _, err := h.Account(t.Context(), s.Revision, "local", "en"); err != errAccount {
		t.Fatal("silently reset corrupt selection")
	}
	if raw, err := os.ReadFile(path); err != nil || !bytes.Equal(raw, corrupt) {
		t.Fatal("corrupt profile was overwritten")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	models := filepath.Join(h.runtime.Profile, "providers.json")
	if err := atomicFile(models, []byte("broken")); err != nil {
		t.Fatal(err)
	}
	s, err = h.Account(t.Context(), s.Revision, "refresh", "en")
	if err != nil || s.Account.Status != accountSetup {
		t.Fatal("must be able to choose an identity before reading models", err)
	}
	s, err = h.Account(t.Context(), s.Revision, "local", "en")
	if err != nil || s.Account.Status != accountOffline || s.Account.Note != "storage" || h.space.current != nil {
		t.Fatal("damaged model storage did not lock the profile", err)
	}
	if err := atomicFile(models, []byte("[]")); err != nil {
		t.Fatal(err)
	}
	s, err = h.Account(t.Context(), s.Revision, "refresh", "en")
	if err != nil || s.Account.Status != accountLocal || h.space.current == nil {
		t.Fatal("repair and retry failed", err)
	}
}

func TestIdentityChoiceCannotOverrideLogin(t *testing.T) {
	h := New(Runtime{Profile: testProfileDir(t), Site: "https://example.test"}, Dialogs{})
	t.Cleanup(h.Close)
	s, err := h.Open(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	h.auth.flow.Store(&deviceFlow{})
	if _, err := h.Account(t.Context(), s.Revision, "local", "en"); err != errAccount {
		t.Fatal("local choice interrupted pending authorization")
	}
	h.auth.flow.Store(nil)
	if err := h.auth.replaceToken("", "synthetic"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Account(t.Context(), s.Revision, "local", "en"); err != errGone {
		t.Fatal("another window's selection was ignored")
	}
	if token, local, err := h.auth.selection(); err != nil || token != "synthetic" || local.Selected {
		t.Fatal("changed a newer session")
	}
}
