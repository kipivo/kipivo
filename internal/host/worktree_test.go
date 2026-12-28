package host

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type worktreeFixture struct {
	*Host
	store taskStore
	root  identity
	git   func(...string) string
}

func TestGitBinarySkipsMulticallSymlink(t *testing.T) {
	bin, err := gitBinary()
	if err != nil {
		t.Skip("Git unavailable")
	}
	dir := t.TempDir()
	shim := filepath.Join(dir, "git-ai"+exeSuffix)
	if err := os.WriteFile(shim, []byte("not Git"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(shim, filepath.Join(dir, "git"+exeSuffix)); err != nil {
		t.Skip("symlinks unavailable")
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+filepath.Dir(bin))
	if selected, err := gitBinary(); err != nil || selected != bin {
		t.Fatal("shim shadowed Git", err)
	}
	t.Setenv("PATH", dir)
	if _, err := gitBinary(); err != errWorktreeGit {
		t.Fatal("accepted shim without Git", err)
	}
}

func worktreeRepo(t *testing.T) worktreeFixture {
	t.Helper()
	h := reviewHost(t)
	h.connectTaskWindow()
	trash := t.TempDir()
	h.dialogs.Trash = func(path string) error {
		return os.Rename(path, filepath.Join(trash, filepath.Base(path)))
	}
	h.runtime.Core = testCore(t)
	bin, err := gitBinary()
	if err != nil {
		t.Skip("Git is required to prepare a worktree fixture")
	}
	root := h.space.folder
	home := t.TempDir()
	git := func(args ...string) string {
		t.Helper()
		cmd := exec.Command(bin, args...)
		cmd.Dir = root.path
		cmd.Env = []string{"HOME=" + home, "GIT_CONFIG_NOSYSTEM=1", "PATH=" + filepath.Dir(bin)}
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("fixture git %s: %v (%s)", args[0], err, out)
		}
		return strings.TrimSpace(string(out))
	}
	git("init", "-q")
	git("config", "core.autocrlf", "false")
	for name, text := range map[string]string{"sample.txt": "committed\n", ".gitignore": "ignored.txt\n"} {
		if err := os.WriteFile(filepath.Join(root.path, name), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	git("add", "--all")
	git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture")
	h.space.sources.profiles = []Profile{{ID: "chosen", Name: "Local", BaseURL: "http://localhost"}}
	store, err := h.runtime.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	if err := store.edit(func(q *queue) (bool, error) { q.Paused = true; return true, nil }); err != nil {
		t.Fatal(err)
	}
	return worktreeFixture{h, store, root, git}
}

func (f worktreeFixture) request(t *testing.T, action, id string) (TaskList, error) {
	t.Helper()
	return f.Tasks(t.Context(), f.space.version, TaskRequest{
		Action: action, ID: id, Title: "isolated", Goal: "inspect", Provider: "chosen", Worktree: action == "create",
	})
}

func (f worktreeFixture) enqueue(t *testing.T) Task {
	t.Helper()
	view, err := f.request(t, "create", "")
	if err != nil || len(view.Items) != 1 || view.Items[0].Worktree == nil || view.Items[0].Worktree.Attached {
		t.Fatalf("unexpected isolated task: %v", err)
	}
	if _, err := os.Lstat(worktreePath(f.root.path, view.Selected)); !os.IsNotExist(err) {
		t.Fatal("paused task already touched Git")
	}
	return view.Items[0]
}

func (f worktreeFixture) provision(t *testing.T, task Task) string {
	t.Helper()
	running := f.startCopy(t, task)
	if err := f.store.finish(running, taskResult{answer: "finished"}); err != nil {
		t.Fatal(err)
	}
	return running.Checkout.Root
}

func (f worktreeFixture) startCopy(t *testing.T, task Task) savedTask {
	t.Helper()
	var claimed *savedTask
	if err := f.store.edit(func(q *queue) (bool, error) {
		q.Paused = false
		claimed, _ = q.claim(time.Now().UnixMilli(), activeWindows{"guest": true})
		if claimed == nil || claimed.ID != task.ID || claimed.Status != taskProvisioning || !q.running(*claimed) {
			t.Fatal("missing worktree provisioning claim")
		}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	dir, err := f.runtime.provision(t.Context(), *claimed)
	if err != nil {
		t.Fatalf("provision: %v", err)
	}
	q, err := f.store.snapshot()
	if err != nil || q.Items[0].Status != taskRunning || q.Items[0].Checkout != dir.reference() {
		t.Fatal("model was allowed to start without a pinned checkout")
	}
	return q.Items[0]
}

func TestWorktreePathsAfterRename(t *testing.T) {
	f := worktreeRepo(t)
	f.dialogs.Confirm = func(_ context.Context, kind, _, _, _ string) bool { return kind == "task-worktree" }
	task := f.startCopy(t, f.enqueue(t))
	parent := filepath.Dir(f.root.path)
	base := filepath.Base(f.root.path)
	if task.Checkout.Root != filepath.Join(parent, ".kipivo-worktrees", base, task.ID) {
		t.Fatal("new checkout in wrong location")
	}
	previous := filepath.Join(parent, ".kipivo-mygo-worktrees", base, task.ID)
	if err := os.MkdirAll(filepath.Dir(previous), 0700); err != nil {
		t.Fatal(err)
	}
	f.git("worktree", "move", task.Checkout.Root, previous)
	dir, err := project(previous, f.runtime.Profile)
	if err != nil {
		t.Fatal(err)
	}
	task.Checkout = dir.reference()
	if _, _, err = f.runtime.checkCheckout(t.Context(), task, true); err != nil {
		t.Fatalf("pinned checkout from original profile: %v", err)
	}
	task.Checkout.Key = "stale"
	if _, _, err = f.runtime.checkCheckout(t.Context(), task, true); err == nil {
		t.Fatal("accepted different checkout identity")
	}
	task.Checkout.Root = filepath.Join(parent, "unrelated", base, task.ID)
	if task.validWorktree() {
		t.Fatal("accepted an unrecognized checkout path")
	}
}

func TestWorktreeTaskLifecycle(t *testing.T) {
	f := worktreeRepo(t)
	base := f.git("rev-parse", "HEAD")
	var prompts []string
	f.dialogs.Confirm = func(_ context.Context, kind, _, path, extra string) bool {
		prompts = append(prompts, kind)
		return (kind == "task-worktree" && path == f.root.path && strings.Contains(extra, base[:12]) && strings.Contains(extra, "kipivo/task/")) ||
			(kind == "task-remove" && strings.Contains(path, worktreeRootName) && strings.Contains(extra, "kipivo/task/"))
	}
	task := f.enqueue(t)
	if task.Worktree.Base != base {
		t.Fatal("wrong approved commit")
	}
	if err := os.WriteFile(filepath.Join(f.root.path, "sample.txt"), []byte("new source\n"), 0600); err != nil {
		t.Fatal(err)
	}
	f.git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qam", "advance source")
	if err := os.WriteFile(filepath.Join(f.root.path, ".env"), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	dir := f.provision(t, task)
	if got, err := os.ReadFile(filepath.Join(dir, "sample.txt")); err != nil || string(got) != "committed\n" {
		t.Fatal("task picked up source changes after consent")
	}
	if _, err := os.Stat(filepath.Join(dir, ".env")); !os.IsNotExist(err) {
		t.Fatal("unexpected extra files")
	}
	view, err := f.request(t, "list", task.ID)
	if err != nil || view.Answer != "finished" || view.Items[0].Status != taskReview || !view.Items[0].Worktree.Attached {
		t.Fatalf("review unavailable: %v", err)
	}
	raw, _ := json.Marshal(view)
	if bytes.Contains(raw, []byte(worktreeRootName)) || bytes.Contains(raw, []byte(f.root.key())) || bytes.Contains(raw, []byte("Checkout")) {
		t.Fatal("private identity crossed the WebView boundary")
	}
	f.dialogs.Reveal = func(path string) error {
		if path != dir {
			t.Fatal("wrong checkout revealed")
		}
		return nil
	}
	if err := f.RevealTaskWorktree(t.Context(), f.space.version, task.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.request(t, "delete", task.ID); err != errWorktreeAttached {
		t.Fatal("attached task was deleted")
	}
	if count, ready := f.ownerTaskCounts(); count != 1 || ready != 0 {
		t.Fatal("cleanup counted a managed directory")
	}
	if err := f.store.edit(func(q *queue) (bool, error) {
		if len(q.clearCompleted("guest")) != 0 {
			t.Fatal("bulk delete orphaned worktree")
		}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	removed, err := f.request(t, "remove-worktree", task.ID)
	if err != nil || removed.Items[0].Worktree.Attached || removed.Items[0].Status != taskDone || removed.Answer != "finished" {
		t.Fatalf("remove checkout: %v", err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) || f.git("rev-parse", task.Worktree.Branch) != base || strings.Join(prompts, ",") != "task-worktree,task-remove" {
		t.Fatal("cleanup did not preserve the original branch and require a new approval")
	}
	f.dialogs.Confirm = func(_ context.Context, kind, _, path, _ string) bool {
		return kind == "task-worktree" && path == f.root.path
	}
	if _, err := f.request(t, "pause", ""); err != nil {
		t.Fatal(err)
	}
	newView, err := f.request(t, "retry", task.ID)
	if err != nil || newView.Items[0].Worktree == nil || newView.Items[0].Worktree.Attached || newView.Items[0].Worktree.Branch == task.Worktree.Branch || newView.Items[0].Worktree.Base == base {
		t.Fatalf("retry did not prepare a fresh isolated task: %v", err)
	}
	if _, err := f.request(t, "delete", task.ID); err != nil {
		t.Fatal(err)
	}
}

func TestWorktreeReviewAndDirtyCleanup(t *testing.T) {
	f := worktreeRepo(t)
	task := f.enqueue(t)
	dir := f.provision(t, task)
	for _, name := range []string{"ignored.txt", ".env", "dist/data", "ordinary.txt", "sample.txt"} {
		file := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte("changed\n"), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := f.request(t, "remove-worktree", task.ID); err != errWorktreeDirty {
			t.Fatalf("did not protect %s: %v", name, err)
		}
		if name != "sample.txt" {
			if err := os.Remove(file); err != nil {
				t.Fatal(err)
			}
		}
	}
	list, err := f.TaskChanges(t.Context(), f.space.version, task.ID)
	if err != nil || len(list.Files) != 1 || list.Files[0].Path != "sample.txt" || list.Summary.Branch != task.Worktree.Branch {
		t.Fatalf("missing task change: %v", err)
	}
	preview, err := f.TaskInspect(t.Context(), f.space.version, task.ID, "sample.txt")
	if err != nil || !strings.Contains(preview.Diff, "-committed\n+changed") || f.gitPaths != nil {
		t.Fatalf("task preview escaped into main checkout: %v", err)
	}
	for _, name := range []string{".env", "../sample.txt", "clean.txt"} {
		if _, err := f.TaskInspect(t.Context(), f.space.version, task.ID, name); err == nil {
			t.Fatal("unlisted file previewed")
		}
	}
	if _, err := f.TaskChanges(t.Context(), f.space.version-1, task.ID); err != errGone {
		t.Fatal("stale task read")
	}
	if err := os.Rename(dir, dir+"-original"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := f.request(t, "remove-worktree", task.ID); err != errWorktreeMissing {
		t.Fatal("replacement deleted")
	}
	if _, err := f.TaskChanges(t.Context(), f.space.version, task.ID); err != errWorktreeMissing {
		t.Fatal("replacement read")
	}
}

func TestWorktreeConsentAndOwner(t *testing.T) {
	f := worktreeRepo(t)
	f.dialogs.Confirm = func(context.Context, string, string, string, string) bool { return false }
	if _, err := f.request(t, "create", ""); err != errAccess {
		t.Fatal("denied worktree task accepted")
	}
	f.dialogs.Confirm = func(context.Context, string, string, string, string) bool { f.space.version++; return true }
	if _, err := f.request(t, "create", ""); err != errGone {
		t.Fatal("stale task approval accepted")
	}
	if _, err := os.Lstat(filepath.Join(filepath.Dir(f.root.path), worktreeRootName)); !os.IsNotExist(err) {
		t.Fatal("checkout created before approval")
	}
	f.dialogs.Confirm = func(context.Context, string, string, string, string) bool { return true }
	task := f.enqueue(t)
	dir := f.provision(t, task)
	f.dialogs.Confirm = func(context.Context, string, string, string, string) bool { return false }
	if _, err := f.request(t, "remove-worktree", task.ID); err != errAccess {
		t.Fatal("denied cleanup accepted")
	}
	f.dialogs.Confirm = func(context.Context, string, string, string, string) bool { f.space.version++; return true }
	if _, err := f.request(t, "remove-worktree", task.ID); err != errGone {
		t.Fatal("stale cleanup accepted")
	}
	f.auth.accountID = "another"
	f.dialogs.Confirm = func(context.Context, string, string, string, string) bool {
		t.Fatal("foreign approval prompted")
		return true
	}
	if _, err := f.request(t, "remove-worktree", task.ID); err != errWorktreeMissing {
		t.Fatal("foreign checkout removed")
	}
	if _, err := f.TaskChanges(t.Context(), f.space.version, task.ID); err != errWorktreeMissing {
		t.Fatal("foreign task listed")
	}
	if _, err := f.TaskInspect(t.Context(), f.space.version, task.ID, "sample.txt"); err != errWorktreeMissing {
		t.Fatal("foreign task previewed")
	}
	if err := f.RevealTaskWorktree(t.Context(), f.space.version, task.ID); err != errWorktreeMissing {
		t.Fatal("foreign folder revealed")
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatal("checkout lost after canceled or foreign approval")
	}
}

func TestWorktreeProvisioningRecovery(t *testing.T) {
	for _, action := range []string{"cancel", "pause", "crash"} {
		t.Run(action, func(t *testing.T) {
			f := worktreeRepo(t)
			task := f.enqueue(t)
			dir, err := reserveCheckout(f.root, f.runtime.Profile, task.ID)
			if err != nil {
				t.Fatal(err)
			}
			if err := f.store.edit(func(q *queue) (bool, error) {
				q.Paused = false
				claim, _ := q.claim(time.Now().UnixMilli(), activeWindows{"guest": true})
				if claim == nil || q.provisioning(*claim) == nil {
					t.Fatal("no claim")
				}
				q.Items[0].Checkout = dir.reference()
				q.Items[0].Worktree.Attached = true
				if action != "crash" {
					if _, err := q.apply("guest", TaskRequest{Action: action, ID: task.ID}, savedTask{}); err != nil {
						t.Fatal(err)
					}
					if q.running(*claim) {
						t.Fatal("stopped checkout can still run")
					}
				}
				return true, nil
			}); err != nil {
				t.Fatal(err)
			}
			if err := f.runtime.RunService(t.Context()); err != nil {
				t.Fatal(err)
			}
			view, err := f.request(t, "list", task.ID)
			want := taskInterrupted
			if action == "cancel" {
				want = taskCanceled
			}
			if err != nil || view.Items[0].Status != want || !view.Items[0].Worktree.Attached || view.Answer != "" {
				t.Fatalf("recovered task: %v", err)
			}
			if _, err := f.request(t, "remove-worktree", task.ID); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(dir.path); !os.IsNotExist(err) {
				t.Fatal("empty reservation did not clear")
			}
		})
	}
}

func TestWorktreeIsolationGuards(t *testing.T) {
	t.Run("hidden index change", func(t *testing.T) {
		f := worktreeRepo(t)
		task := f.enqueue(t)
		dir := f.provision(t, task)
		f.git("-C", dir, "update-index", "--assume-unchanged", "sample.txt")
		if err := os.WriteFile(filepath.Join(dir, "sample.txt"), []byte("preserve\n"), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := f.request(t, "remove-worktree", task.ID); err != errWorktreeDirty {
			t.Fatal("hidden index edit was not protected")
		}
	})
	t.Run("linked source", func(t *testing.T) {
		f := worktreeRepo(t)
		linked := filepath.Join(filepath.Dir(f.root.path), "linked project")
		f.git("worktree", "add", "--quiet", "-b", "linked", linked)
		var err error
		f.root, err = project(linked, f.runtime.Profile)
		if err != nil {
			t.Fatal(err)
		}
		f.space.folder = f.root
		task := f.enqueue(t)
		dir := f.provision(t, task)
		f.space.folder = identity{}
		if _, err := f.TaskChanges(t.Context(), f.space.version, task.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := f.request(t, "remove-worktree", task.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(dir); !os.IsNotExist(err) || !f.root.valid() {
			t.Fatal("removed the wrong linked checkout")
		}
	})
	t.Run("no git", func(t *testing.T) {
		f := worktreeRepo(t)
		t.Setenv("PATH", t.TempDir())
		if _, err := f.request(t, "create", ""); err != errWorktreeGit {
			t.Fatal("missing Git executable accepted")
		}
		if _, err := f.Tasks(t.Context(), f.space.version, TaskRequest{Action: "create", Title: "normal", Goal: "read", Provider: "chosen"}); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("unsafe config", func(t *testing.T) {
		f := worktreeRepo(t)
		f.git("config", "filter.test.smudge", "fixture")
		if _, err := f.request(t, "create", ""); err != errWorktree {
			t.Fatal("accepted external checkout filter")
		}
	})
	t.Run("link", func(t *testing.T) {
		f := worktreeRepo(t)
		dest := t.TempDir()
		if err := os.Symlink(dest, filepath.Join(filepath.Dir(f.root.path), worktreeRootName)); err != nil {
			t.Skip("fixture symlink unavailable")
		}
		if _, err := reserveCheckout(f.root, f.runtime.Profile, randomID()); err != errWorktree {
			t.Fatal("accepted linked checkout parent")
		}
		if children, err := os.ReadDir(dest); err != nil || len(children) != 0 {
			t.Fatal("wrote outside checkout root")
		}
	})
	t.Run("hooks and branch", func(t *testing.T) {
		f := worktreeRepo(t)
		hooks := t.TempDir()
		f.git("config", "core.hooksPath", hooks)
		if err := os.WriteFile(filepath.Join(hooks, "post-checkout"), []byte("#!/bin/sh\nexit 1\n"), 0700); err != nil {
			t.Fatal(err)
		}
		task := f.enqueue(t)
		dir := f.provision(t, task)
		f.git("-C", dir, "-c", "core.hooksPath="+os.DevNull, "checkout", "--quiet", "--no-recurse-submodules", "--detach", "HEAD")
		if _, err := f.request(t, "remove-worktree", task.ID); err != errWorktreeMissing {
			t.Fatal("removed changed branch")
		}
	})
}
