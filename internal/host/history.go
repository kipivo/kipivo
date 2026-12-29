package host

import (
	"context"
	"path/filepath"
)

type history struct {
	library
	enabled, failed bool
	version         string
}

func (current *history) save(store historyStore) {
	version, err := store.update(current.version, &current.library)
	current.failed = err != nil
	if err == nil {
		current.version = version
	}
}

func (current *history) forget(store historyStore) error {
	version, err := store.update(current.version, nil)
	if err == errHistoryChanged {
		current.failed = true
		return nil
	}
	if err == nil {
		*current = history{version: version}
	}
	return err
}

func (h *Host) loadLibrary() {
	h.space.history = history{}
	if h.auth.offline() {
		return
	}
	store, err := h.historyStore()
	if err == nil {
		h.space.history, err = store.load()
	}
	h.space.history.failed = err != nil
}

func (h *Host) remember() {
	if !h.space.history.enabled {
		return
	}
	h.space.captureProject()
	store, err := h.historyStore()
	if err != nil {
		h.space.history.failed = true
		return
	}
	h.space.history.save(store)
}

func (h *Host) SaveHistory(ctx context.Context, rev int, enabled bool, locale string) (State, error) {
	return h.change(rev, func() error {
		if h.auth.offline() {
			return errAccount
		}
		store, err := h.historyStore()
		if err != nil {
			return err
		}
		current := &h.space.history
		if enabled == current.enabled && !current.failed {
			return nil
		}
		if enabled {
			return h.enableHistory(ctx, locale, store)
		}
		if err := current.confirmForget(ctx, store, locale, h.dialogs); err != nil {
			return err
		}
		if !current.enabled && h.auth.info.Status == accountSignedIn {
			// The local originals may now be available to copy again.
			h.auth.info.Note = ""
			h.refreshImportOptions()
		}
		return nil
	})
}

func (current *history) confirmForget(ctx context.Context, store historyStore, locale string, dialogs Dialogs) error {
	if !dialogs.Confirm(ctx, "forget", locale, filepath.Dir(store.path), "") {
		return nil
	}
	if ctx.Err() != nil {
		return errGone
	}
	return current.forget(store)
}

// Only an explicit retry may adopt a newer file. Its version is checked again
// under the file lock after any native confirmation.
func (current history) candidate(store historyStore) (history, error) {
	if current.failed {
		return store.load()
	}
	return current, nil
}

func (h *Host) enableHistory(ctx context.Context, locale string, store historyStore) error {
	w := &h.space
	next, err := w.history.candidate(store)
	if err != nil {
		return err
	}
	merge := next.enabled && next.version != w.history.version && w.folder.path != ""
	if !next.enabled && !h.dialogs.Confirm(ctx, "history", locale, filepath.Dir(store.path), "") {
		return nil
	}
	if merge && !h.dialogs.Confirm(ctx, "merge", locale, w.folder.path, "") {
		return nil
	}
	if ctx.Err() != nil || (merge && !w.folder.valid()) {
		return errGone
	}
	if merge {
		if err := w.merge(next.library); err != nil {
			return err
		}
	}
	next.enabled = true
	w.history = next
	h.remember()
	return nil
}
