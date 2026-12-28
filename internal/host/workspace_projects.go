package host

import "context"

func (h *Host) Choose(ctx context.Context, rev int, locale string) (State, error) {
	return h.ChooseWithDraft(ctx, rev, locale, false)
}

// The WebView owns drafts and unsaved file edits. A true flag can only add a confirmation.
func (h *Host) ChooseWithDraft(ctx context.Context, rev int, locale string, unsent bool) (State, error) {
	return h.change(rev, func() error {
		path, err := h.dialogs.Pick(ctx, true, locale)
		if err != nil || ctx.Err() != nil {
			return errGone
		}
		if path == "" {
			return nil
		}
		folder, err := project(path, h.runtime.Profile)
		if err != nil {
			return err
		}
		return h.space.chooseProject(ctx, folder, locale, h.dialogs, unsent)
	})
}

func (w *workspace) chooseProject(ctx context.Context, folder identity, locale string, dialogs Dialogs, unsent bool) error {
	if folder.path == w.folder.path && w.folder.valid() {
		return nil
	}
	if w.history.enabled && w.history.failed {
		return errStore
	}
	if w.folder.path != "" && !w.history.enabled && (unsent || w.hasMessages()) && (dialogs.Confirm == nil || !dialogs.Confirm(ctx, "switch", locale, folder.path, "")) {
		return nil
	}
	return w.enterProject(ctx, folder)
}

func (h *Host) Reopen(ctx context.Context, rev int, id, locale string) (State, error) {
	return h.change(rev, func() error {
		folder, err := h.space.history.resolve(id, h.runtime.Profile)
		if err != nil {
			return err
		}
		if !h.dialogs.Confirm(ctx, "reopen", locale, folder.path, "") {
			return nil
		}
		return h.space.enterProject(ctx, folder)
	})
}

// Both native flows recheck the directory after the last user interaction.
func (w *workspace) enterProject(ctx context.Context, folder identity) error {
	if ctx.Err() != nil || !folder.valid() {
		return errProject
	}
	if w.history.enabled && w.history.failed {
		return errStore
	}
	w.activate(folder)
	return nil
}
