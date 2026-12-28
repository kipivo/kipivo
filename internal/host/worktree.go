package host

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

var (
	errWorktree         = errors.New("WORKTREE_FAILED")
	errWorktreeGit      = errors.New("WORKTREE_GIT")
	errWorktreeAttached = errors.New("WORKTREE_ATTACHED")
	errWorktreeDirty    = errors.New("WORKTREE_DIRTY")
	errWorktreeMissing  = errors.New("WORKTREE_MISSING")
	errWorktreeChanged  = errors.New("WORKTREE_CHANGED")
)

const worktreeRootName = ".kipivo-worktrees"

// Only these labels cross the WebView boundary. The private queue pins both
// directories; the UI never chooses a checkout path, branch or starting commit.
type TaskWorktree struct {
	Branch   string `json:"branch"`
	Base     string `json:"base"`
	Attached bool   `json:"attached"`
}

func worktreeBranch(id string) string {
	return "kipivo/task/" + id[:min(len(id), 16)]
}

func worktreePath(root, id string) string {
	return filepath.Join(filepath.Dir(root), worktreeRootName, filepath.Base(root), id)
}

func (t savedTask) validWorktree() bool {
	if len(t.Outputs) > maxTaskOutputs || (len(t.Outputs) > 0 && !t.attached()) {
		return false
	}
	for path, hash := range t.Outputs {
		if !reviewable(path) || len(hash) != 64 || !isHex(hash) {
			return false
		}
	}
	if t.Worktree == nil {
		return t.Checkout == (projectRef{})
	}
	if !taskID.MatchString(t.ID) || t.Worktree.Branch != worktreeBranch(t.ID) ||
		len(t.Worktree.Base) != 40 || !isHex(t.Worktree.Base) || !filepath.IsAbs(t.Root) || t.Key == "" {
		return false
	}
	if !t.attached() {
		return t.Checkout == (projectRef{})
	}
	// Git records the absolute path. A migrated queue can still refer to an
	// existing checkout under the previous name. Never discover or move it.
	previous := filepath.Join(filepath.Dir(t.Root), ".kipivo-mygo-worktrees", filepath.Base(t.Root), t.ID)
	return t.Checkout.Key != "" && (t.Checkout.Root == worktreePath(t.Root, t.ID) || t.Checkout.Root == previous)
}

func gitBinary() (string, error) {
	// Resolving a multicall shim such as git -> git-ai changes argv[0].
	// Find a real Git installation without executing probes or a login shell.
	name := "git" + exeSuffix
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		if !filepath.IsAbs(dir) {
			continue
		}
		if git := external(filepath.Join(dir, name)); git.valid() && strings.EqualFold(filepath.Base(git.path), name) {
			return git.path, nil
		}
	}
	return "", errWorktreeGit
}

// The only system Git operations are approved worktree mutations. Disable
// inherited configuration, hooks, automatic maintenance and remote access.
func gitMutation(ctx context.Context, root identity, git string, args ...string) *exec.Cmd {
	env := []string{
		"GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=" + os.DevNull, "GIT_ATTR_NOSYSTEM=1",
		"GIT_TERMINAL_PROMPT=0", "GIT_ALLOW_PROTOCOL=", "GIT_NO_LAZY_FETCH=1",
		"GIT_NO_REPLACE_OBJECTS=1", "GIT_DIR=" + filepath.Join(root.path, ".git"), "LC_ALL=C",
	}
	// A regular file cannot contain hooks on either platform.
	opts := []string{"-c", "core.hooksPath=" + git, "-c", "core.fsmonitor=false",
		"-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", "submodule.recurse=false",
		"-c", "credential.helper=", "worktree"}
	return command(ctx, root.path, env, git, append(opts, args...)...)
}

// The helper checks local configuration before checkout. For an existing
// checkout it also checks Git's backlink, common directory and exact branch.
func (r Runtime) worktreeHead(ctx context.Context, root identity, args ...string) (string, error) {
	if !root.valid() {
		return "", errProject
	}
	if !executable(r.Core) {
		return "", errRuntime
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	data, large, err := r.readTaskGit(ctx, root, nil, 40, args...)
	if err != nil || large || !root.valid() {
		return "", errWorktree
	}
	if string(data) == "dirty" {
		return "", errWorktreeDirty
	}
	if len(data) != 40 || !isHex(string(data)) {
		return "", errWorktree
	}
	return string(data), nil
}

func (r Runtime) planWorktree(ctx context.Context, root identity, id string) (*TaskWorktree, error) {
	if _, err := gitBinary(); err != nil {
		return nil, err
	}
	oid, err := r.worktreeHead(ctx, root)
	if err != nil {
		return nil, err
	}
	return &TaskWorktree{Branch: worktreeBranch(id), Base: oid}, nil
}

func reserveCheckout(root identity, profile, id string) (identity, error) {
	if !root.valid() || !taskID.MatchString(id) {
		return identity{}, errProject
	}
	dest := worktreePath(root.path, id)
	parent := filepath.Dir(dest)
	// Check both private parents independently. Never follow a pre-existing
	// link or adopt a leaf that happens to have the expected name.
	for _, dir := range []string{filepath.Dir(parent), parent} {
		if strings.EqualFold(dir, root.path) || ensureSubdir(dir) != nil {
			return identity{}, errWorktree
		}
		resolved, err := filepath.EvalSymlinks(dir)
		if err != nil || resolved != dir {
			return identity{}, errWorktree
		}
	}
	if err := os.Mkdir(dest, 0700); err != nil {
		return identity{}, errWorktree
	}
	folder, err := project(dest, profile)
	if err != nil || folder.path != dest || folder.key() == "" {
		return identity{}, errProject
	}
	return folder, nil
}

func (r Runtime) checkCheckout(ctx context.Context, t savedTask, clean bool) (identity, string, error) {
	if t.Worktree == nil || !t.Worktree.Attached || !t.validWorktree() {
		return identity{}, "", errWorktreeMissing
	}
	root, err := t.resolveProject(r.Profile)
	if err != nil {
		return identity{}, "", err
	}
	folder, err := t.Checkout.resolveProject(r.Profile)
	if err != nil || root.path != t.Root || folder.path != t.Checkout.Root {
		return identity{}, "", errWorktreeMissing
	}
	args := []string{folder.path, t.ID}
	if clean {
		args = append(args, "--clean")
	}
	oid, err := r.worktreeHead(ctx, root, args...)
	if err != nil || !folder.valid() {
		if err == errWorktreeDirty {
			return identity{}, "", err
		}
		return identity{}, "", errWorktreeMissing
	}
	return folder, oid, nil
}

// Persist the reserved identity before Git starts, then publish "running" only
// after verifying the result. Neither Git nor inference runs under a queue lock.
func (r Runtime) provision(ctx context.Context, t savedTask) (identity, error) {
	if t.Status != taskProvisioning || t.Worktree == nil || t.Worktree.Attached || !t.validWorktree() {
		return identity{}, errWorktree
	}
	root, err := t.resolveProject(r.Profile)
	if err != nil {
		return identity{}, err
	}
	git, err := gitBinary()
	if err != nil {
		return identity{}, err
	}
	store, err := r.taskStore()
	if err != nil {
		return identity{}, err
	}
	// A scheduled task uses the approved commit even if the source HEAD moved.
	if oid, err := r.worktreeHead(ctx, root, "--base", t.Worktree.Base); err != nil || oid != t.Worktree.Base {
		return identity{}, errWorktree
	}
	folder, err := reserveCheckout(root, r.Profile, t.ID)
	if err != nil {
		return identity{}, err
	}
	ref := folder.reference()
	err = store.edit(func(q *queue) (bool, error) {
		item := q.provisioning(t)
		if item == nil || ctx.Err() != nil {
			return false, errStopped
		}
		item.Checkout = ref
		item.Worktree.Attached = true
		t = *item
		return true, nil
	})
	if err != nil {
		if folder.valid() {
			_ = os.Remove(folder.path) // Only an empty, just-reserved directory.
		}
		return identity{}, err
	}
	if !root.valid() || !folder.valid() {
		return identity{}, errProject
	}
	add, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := gitMutation(add, root, git, "add", "--quiet", "--no-track", "-b", t.Worktree.Branch, folder.path, t.Worktree.Base)
	if err := cmd.Run(); err != nil {
		return identity{}, errWorktree
	}
	_, oid, err := r.checkCheckout(ctx, t, true)
	if err != nil || oid != t.Worktree.Base {
		return identity{}, errWorktree
	}
	err = store.edit(func(q *queue) (bool, error) {
		item := q.provisioning(t)
		if item == nil || ctx.Err() != nil {
			return false, errStopped
		}
		item.mark(taskRunning)
		return true, nil
	})
	return folder, err
}
