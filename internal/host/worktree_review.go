package host

import (
	"context"
	"slices"
	"time"
)

func (s taskService) checkoutTask(id string) (savedTask, error) {
	q, err := s.store.snapshot()
	if err != nil {
		return savedTask{}, err
	}
	i := q.index(s.owner, id)
	if i < 0 || q.Items[i].pending() || !q.Items[i].attached() {
		return savedTask{}, errWorktreeMissing
	}
	return q.Items[i], nil
}

// Recheck both the foreground caller and the original task after a dialog or
// a read. A task may belong to a different project from the open workspace.
func (h *Host) lockCheckout(ctx context.Context, rev int, s taskService, t savedTask) error {
	if err := h.lockRevision(rev); err != nil {
		return err
	}
	if ctx.Err() != nil || h.auth.offline() || s.owner != h.auth.owner() {
		h.mu.Unlock()
		return errGone
	}
	current, err := s.checkoutTask(t.ID)
	if err != nil || current.Checkout != t.Checkout || current.projectRef != t.projectRef || *current.Worktree != *t.Worktree {
		h.mu.Unlock()
		return errGone
	}
	return nil
}

func readTaskCheckout[T any](ctx context.Context, h *Host, rev int, id string, read func(context.Context, identity, savedTask) (T, error)) (T, error) {
	var zero T
	s, err := h.taskService(rev)
	if err != nil {
		return zero, err
	}
	t, err := s.checkoutTask(id)
	if err != nil {
		return zero, err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	dir, head, err := s.runtime.checkCheckout(ctx, t, false)
	if err != nil {
		return zero, err
	}
	result, err := read(ctx, dir, t)
	if err != nil {
		return zero, err
	}
	// The owner may commit on this branch between reviews, but the branch
	// and commit must be stable across each individual read.
	if _, current, err := s.runtime.checkCheckout(ctx, t, false); err != nil || current != head {
		return zero, errWorktreeChanged
	}
	if err := h.lockCheckout(ctx, rev, s, t); err != nil {
		return zero, err
	}
	defer h.mu.Unlock()
	if _, err := t.resolveProject(s.runtime.Profile); err != nil || !dir.valid() {
		return zero, errWorktreeMissing
	}
	return result, nil
}

func (h *Host) TaskChanges(ctx context.Context, rev int, id string) (Changes, error) {
	list, err := readTaskCheckout(ctx, h, rev, id, func(ctx context.Context, dir identity, t savedTask) (Changes, error) {
		page, err := h.runtime.taskPage(ctx, dir, t)
		if err != nil {
			return Changes{}, err
		}
		if current, err := h.projectAt(rev); err == nil && current.valid() {
			page.CurrentProject = current.reference() == t.projectRef
		}
		return page, nil
	})
	if err != nil {
		// A stale read has no displayable paths or branch metadata. Return
		// an empty page so a caller can also safely clear its previous view.
		return Changes{Summary: &GitSummary{}, Files: []Change{}}, err
	}
	return list, nil
}

func (h *Host) TaskInspect(ctx context.Context, rev int, id, name string) (Comparison, error) {
	if !reviewable(name) {
		return Comparison{}, errFile
	}
	views, err := h.inspectTaskFiles(ctx, rev, id, []string{name}, false)
	return views[name], err
}

// Task previews may belong to any project owned by the account. References
// sent to a conversation must also belong to the current source project.
func (h *Host) inspectTaskFiles(ctx context.Context, rev int, id string, names []string, forChat bool) (map[string]Comparison, error) {
	return readTaskCheckout(ctx, h, rev, id, func(ctx context.Context, dir identity, t savedTask) (map[string]Comparison, error) {
		if forChat {
			folder, err := h.projectAt(rev)
			if err != nil || !folder.valid() || folder.reference() != t.projectRef {
				return nil, errReferenceChanged
			}
		}
		// Authorize the whole group against a fresh bounded page for this
		// checkout. Never read from or populate the foreground path cache.
		page, err := h.runtime.taskPage(ctx, dir, t)
		if err != nil {
			return nil, err
		}
		var ordinary, ignored []string
		for _, name := range names {
			i := slices.IndexFunc(page.Files, func(f Change) bool { return f.Path == name })
			if i < 0 {
				return nil, errFile
			}
			if page.Files[i].IgnoredOutput {
				ignored = append(ignored, name)
			} else {
				ordinary = append(ordinary, name)
			}
		}
		views, err := h.runtime.inspectFiles(ctx, dir, ordinary)
		if err != nil {
			return nil, err
		}
		for _, name := range ignored {
			view, err := inspectTaskOutput(dir, name, t.Outputs[name])
			views[name], err = versionComparison(dir, view, err)
			if err != nil {
				return nil, err
			}
		}
		return views, nil
	})
}

func (h *Host) RevealTaskWorktree(ctx context.Context, rev int, id string) error {
	s, err := h.taskService(rev)
	if err != nil {
		return err
	}
	t, err := s.checkoutTask(id)
	if err != nil {
		return err
	}
	if err := h.lockCheckout(ctx, rev, s, t); err != nil {
		return err
	}
	defer h.mu.Unlock()
	// Even a partial checkout should be recoverable in the file manager.
	dir, err := t.Checkout.resolveProject(s.runtime.Profile)
	if err != nil {
		dir, err = t.retiringCopy(s.runtime.Profile)
	}
	if err != nil || s.dialogs.Reveal == nil || s.dialogs.Reveal(dir.path) != nil {
		return errWorktreeMissing
	}
	return nil
}
