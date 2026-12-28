package host

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"time"
)

// A deterministic sibling makes an interrupted move recoverable after restart.
// Check the original physical directory identity even though its path changed.
func (t savedTask) retiringPath() string {
	return filepath.Join(filepath.Dir(t.Checkout.Root), "Kipivo-"+t.ID)
}

func (t savedTask) retiringCopy(profile string) (identity, error) {
	dir, err := project(t.retiringPath(), profile)
	if err != nil || dir.path != t.retiringPath() || dir.keyFor(t.Checkout.Root) != t.Checkout.Key {
		return identity{}, errWorktreeMissing
	}
	return dir, nil
}

func absent(path string) bool {
	_, err := os.Lstat(path)
	return errors.Is(err, os.ErrNotExist)
}

func (t savedTask) checkoutMissing() bool {
	return absent(t.Checkout.Root) && absent(t.retiringPath())
}

func (h *Host) removeTaskWorktree(ctx context.Context, rev int, s taskService, req TaskRequest) error {
	t, err := s.checkoutTask(req.ID)
	if err != nil {
		return err
	}
	kind := "task-remove"
	if t.checkoutMissing() {
		kind = "task-forget-copy"
	}
	if !s.dialogs.Confirm(ctx, kind, req.Locale, t.Checkout.Root, t.Worktree.Branch) {
		return errAccess
	}
	unlock, err := fileLock(s.store.path("cleanup.lock"), false)
	if err != nil {
		return err
	}
	defer unlock()
	if kind == "task-forget-copy" {
		// Forgetting a missing copy never needs the original repository and
		// must never turn into a removal if the directory reappears.
		if err := h.lockCheckout(ctx, rev, s, t); err != nil {
			return err
		}
		defer h.mu.Unlock()
		if !t.checkoutMissing() {
			return errWorktreeMissing
		}
	} else if err := h.cleanCheckout(ctx, rev, s, t); err != nil {
		return err
	}
	// Commit the receipt even if the caller closed after authorizing the move.
	return s.store.edit(func(q *queue) (bool, error) {
		i := q.index(s.owner, t.ID)
		if i < 0 || q.Items[i].pending() || q.Items[i].Checkout != t.Checkout || !q.Items[i].attached() {
			return false, errGone
		}
		item := &q.Items[i]
		item.Checkout = projectRef{}
		item.Outputs = nil
		item.Worktree.Attached = false
		if item.Status == taskReview {
			item.mark(taskDone)
		}
		return true, nil
	})
}

// Re-authorize both before moving the folder and before handing it to the OS.
// The host mutex and the queue lock are never held while waiting for Git.
func (h *Host) allowCleanup(ctx context.Context, rev int, s taskService, t savedTask, root, dir identity) error {
	if err := h.lockCheckout(ctx, rev, s, t); err != nil {
		return err
	}
	defer h.mu.Unlock()
	for _, path := range []string{t.Checkout.Root, t.retiringPath()} {
		if rel, err := filepath.Rel(path, h.space.folder.path); err == nil && filepath.IsLocal(rel) {
			return errWorktreeAttached
		}
	}
	if !root.valid() || !dir.valid() || dir.keyFor(t.Checkout.Root) != t.Checkout.Key {
		return errWorktreeMissing
	}
	return nil
}

func (h *Host) cleanCheckout(ctx context.Context, rev int, s taskService, t savedTask) error {
	root, err := t.resolveProject(s.runtime.Profile)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if !absent(t.retiringPath()) {
		// A prior interruption may have left the checked-out files in transit.
		// Only restore our own directory and never replace a newly created one.
		dir, err := t.retiringCopy(s.runtime.Profile)
		if err != nil || !absent(t.Checkout.Root) {
			return errWorktreeMissing
		}
		if err := h.allowCleanup(ctx, rev, s, t, root, dir); err != nil {
			return err
		}
		git, err := gitBinary()
		if err != nil {
			return err
		}
		if err := s.runtime.restoreCheckout(ctx, root, git, t); err != nil {
			return err
		}
	}
	folder, err := t.Checkout.resolveProject(s.runtime.Profile)
	if err != nil {
		return errWorktreeMissing
	}
	// A reservation interrupted before Git started can only be removed empty.
	if absent(filepath.Join(folder.path, ".git")) {
		if err := h.allowCleanup(ctx, rev, s, t, root, folder); err != nil {
			return err
		}
		if os.Remove(folder.path) != nil {
			return errWorktreeDirty
		}
		return nil
	}
	_, head, err := s.runtime.checkCheckout(ctx, t, true)
	if err != nil {
		return err
	}
	git, err := gitBinary()
	if err != nil {
		return err
	}
	if err := h.allowCleanup(ctx, rev, s, t, root, folder); err != nil {
		return err
	}
	if s.dialogs.Trash == nil || !absent(t.retiringPath()) {
		return errWorktree
	}
	// Git's non-forced remove can still discard ignored files. Move first,
	// recheck every kind of change at the new location, then use OS trash.
	stage := t.retiringPath()
	if gitMutation(ctx, root, git, "move", folder.path, stage).Run() != nil {
		return errWorktree
	}
	restore := func(cause error) error {
		if err := s.runtime.restoreCheckout(context.WithoutCancel(ctx), root, git, t); err != nil {
			return err
		}
		return cause
	}
	moved, err := t.retiringCopy(s.runtime.Profile)
	if err != nil {
		return err
	}
	current, err := s.runtime.worktreeHead(ctx, root, stage, t.ID, "--clean")
	if err != nil {
		return restore(err)
	}
	if current != head {
		return restore(errWorktreeChanged)
	}
	if err := h.allowCleanup(ctx, rev, s, t, root, moved); err != nil {
		return restore(err)
	}
	if !absent(folder.path) || s.dialogs.Trash(stage) != nil || !absent(stage) {
		return restore(errWorktree)
	}
	// Only unregister the now absent staging path. Neither the live checkout
	// nor a populated directory is passed to Git for recursive deletion.
	finish, stop := context.WithTimeout(context.WithoutCancel(ctx), 12*time.Second)
	defer stop()
	if !root.valid() || !t.checkoutMissing() || gitMutation(finish, root, git, "remove", stage).Run() != nil {
		return errWorktree
	}
	return nil
}

func (r Runtime) restoreCheckout(ctx context.Context, root identity, git string, t savedTask) error {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	dir, err := t.retiringCopy(r.Profile)
	if err != nil {
		return err
	}
	if _, err := r.worktreeHead(ctx, root, dir.path, t.ID, "--clean"); err != nil && err != errWorktreeDirty {
		return errWorktreeMissing
	}
	if !absent(t.Checkout.Root) || !dir.valid() || !root.valid() ||
		gitMutation(ctx, root, git, "move", dir.path, t.Checkout.Root).Run() != nil {
		return errWorktreeMissing
	}
	return nil
}
