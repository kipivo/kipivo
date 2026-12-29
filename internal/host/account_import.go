package host

import (
	"context"
	"errors"
)

// Only a verified account can see that a local profile has importable data.
// These flags are hints. Never take an owner or a storage key from the UI.
func (h *Host) refreshImportOptions() {
	a := &h.auth
	a.info.HasLocalHistory, a.info.HasLocalTasks = false, false
	if a.info.Status != accountSignedIn || a.token == "" {
		return
	}
	if local, err := a.readLocal(); err == nil {
		a.info.HasLocalHistory, a.info.HasLocalTasks = h.localImportOptions(local.owner(), a.accountID)
	}
}

func (h *Host) transferLocal(ctx context.Context, action, locale string) error {
	a := &h.auth
	if a.info.Status != accountSignedIn || a.token == "" || a.site == "" || h.dialogs.Confirm == nil {
		return errAccount
	}
	kind := "import-history"
	switch action {
	case "importHistory":
		if !a.info.HasLocalHistory {
			return errAccount
		}
		if !h.space.history.enabled && h.space.hasMessages() {
			return errors.New("HISTORY_PRIVATE_CHATS")
		}
	case "moveTasks":
		if !a.info.HasLocalTasks {
			return errAccount
		}
		kind = "move-tasks"
	default:
		return errInvalid
	}
	local, err := a.readLocal()
	if err != nil {
		return err
	}
	target := a.info.Email
	if target == "" {
		target = a.info.Name
	}
	a.info.Note = ""
	if !h.dialogs.Confirm(ctx, kind, locale, string(a.site), target) {
		return nil
	}
	if ctx.Err() != nil {
		return errGone
	}
	// Confirm the recipient again after the modal. Do not hold any file
	// locks while waiting for a person or for the issuer.
	v, err := a.site.verify(ctx, a.token)
	if err == errRevoked {
		a.discardRevoked(a.token)
		return nil
	}
	if err != nil || v.owner != a.accountID {
		return errAccount
	}
	unlock, err := a.lockIdentity()
	if err != nil {
		return err
	}
	defer unlock()
	token, err := a.readToken()
	if err != nil || token != a.token {
		return errGone
	}
	current, err := a.readLocal()
	if err != nil || local != current || ctx.Err() != nil {
		return errGone
	}
	if action == "importHistory" {
		if err := h.copyLocalHistory(local.owner(), v.owner); err != nil {
			if err == errHistoryChanged {
				return errors.New("HISTORY_CHANGED")
			}
			return err
		}
		a.info.Note = "historyImported"
	} else {
		if err := h.moveLocalTasks(local.owner(), v.owner); err != nil {
			return err
		}
		a.info.Note = "tasksMoved"
	}
	h.refreshImportOptions()
	return nil
}
