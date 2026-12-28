package host

import (
	"context"
	"encoding/binary"
	"maps"
	"slices"
	"strings"
)

// Only the worker's own newly created paths and their latest hashes are
// persisted. Never enumerate ignored directories or expose the hash to the UI.
const maxTaskOutputs = 128

func (j job) recordTaskOutput(name, hash string) error {
	store, err := j.runtime.taskStore()
	if err != nil {
		return err
	}
	t := j.task
	return store.edit(func(q *queue) (bool, error) {
		i := q.index(t.Owner, t.ID)
		if i < 0 {
			return false, errGone
		}
		item := &q.Items[i]
		// A cancellation can race with a completed write. Save the receipt
		// even while the worker is stopping so the result remains reviewable.
		if !item.inFlight() || !item.attached() || item.Checkout != t.Checkout ||
			item.projectRef != t.projectRef || *item.Worktree != *t.Worktree {
			return false, errGone
		}
		if item.Outputs == nil {
			item.Outputs = make(map[string]string)
		}
		item.Outputs[name] = hash
		if !item.validWorktree() {
			return false, errLimit
		}
		t.Outputs = item.Outputs
		return true, nil
	})
}

func (r Runtime) taskPage(ctx context.Context, dir identity, t savedTask) (Changes, error) {
	var page Changes
	var err error
	if len(t.Outputs) == 0 {
		page, err = r.changes(ctx, dir)
	} else {
		page, err = r.reviewWithOutputs(ctx, dir, t)
	}
	if err != nil {
		return Changes{}, err
	}
	if page.Summary == nil || page.Summary.Branch != t.Worktree.Branch {
		return Changes{}, errWorktreeChanged
	}
	return page, nil
}

func (r Runtime) reviewWithOutputs(ctx context.Context, dir identity, t savedTask) (Changes, error) {
	root, err := t.resolveProject(r.Profile)
	if err != nil {
		return Changes{}, err
	}
	// Keep the allowlist local. Only its names go to the verified checkout,
	// never the host's output hashes or an enumeration of ignored files.
	names := slices.Sorted(maps.Keys(t.Outputs))
	if len(names) > maxTaskOutputs {
		return Changes{}, errFile
	}
	for _, name := range names {
		if !reviewable(name) {
			return Changes{}, errFile
		}
	}
	input := []byte(strings.Join(names, "\x00") + "\x00")
	raw, large, err := r.readTaskGit(ctx, root, input, 4+summaryLimit+statusLimit, dir.path, t.ID, "--review")
	if err != nil || large || !root.valid() || !dir.valid() {
		return Changes{}, errWorktreeMissing
	}
	return parseTaskView(raw, names)
}

func parseTaskView(raw []byte, names []string) (Changes, error) {
	if len(raw) < 4 {
		return Changes{}, errFile
	}
	count := binary.BigEndian.Uint32(raw)
	page, err := parseGitView(raw[4:])
	if err != nil || count > uint32(len(names)) || count > uint32(len(page.Files)) {
		return Changes{}, errFile
	}
	seen := make(map[string]bool, len(page.Files))
	for i, file := range page.Files {
		if seen[file.Path] {
			return Changes{}, errFile
		}
		seen[file.Path] = true
		if i < int(count) {
			at, found := slices.BinarySearch(names, file.Path)
			if !found || file.Index != "?" || file.Work != "?" {
				return Changes{}, errFile
			}
			names = names[at+1:]
			page.Files[i].IgnoredOutput = true
		}
	}
	return page, nil
}

func inspectTaskOutput(dir identity, name, expected string) (Comparison, error) {
	parent, err := openParent(dir, name)
	if err != nil {
		return Comparison{}, err
	}
	defer parent.Close()
	current, _, err := readLocal(parent, name)
	if err != nil || fingerprint(current) != expected {
		return Comparison{}, errConflict
	}
	return compare(name, nil, current)
}
