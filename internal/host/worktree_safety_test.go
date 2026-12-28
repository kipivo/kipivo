package host

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func (f worktreeFixture) writer(t *testing.T, task savedTask) tools {
	t.Helper()
	dir, err := task.Checkout.resolveProject(f.runtime.Profile)
	if err != nil {
		t.Fatal(err)
	}
	return tools{job: job{
		runtime: f.runtime, folder: dir, background: true, task: &task,
		rights: access{write: true}, diff: diffCount,
	}}
}

func TestWorktreePinnedBaseSurvivesUnbornSource(t *testing.T) {
	f := worktreeRepo(t)
	task := f.enqueue(t)
	f.git("symbolic-ref", "HEAD", "refs/heads/unborn")
	dir := f.provision(t, task)
	if f.git("-C", dir, "rev-parse", "HEAD") != task.Worktree.Base || f.git("symbolic-ref", "HEAD") != "refs/heads/unborn" {
		t.Fatal("provisioning depended on or changed the moved source HEAD")
	}
}

func TestWorktreeRuntimeAndReadGuards(t *testing.T) {
	for _, change := range []string{"branch", "commit"} {
		t.Run(change, func(t *testing.T) {
			f := worktreeRepo(t)
			task := f.startCopy(t, f.enqueue(t))
			dir := task.Checkout.Root
			worker := f.writer(t, task)
			if reply, err := worker.handle(t.Context(), prefix+"1\tcheck_checkout\t\t"); err != nil || !strings.Contains(reply, "\tok\t") {
				t.Fatal("approved checkout was not available")
			}
			if err := f.store.finish(task, taskResult{answer: "finished"}); err != nil {
				t.Fatal(err)
			}
			// Interleave the change after authorization and before the public
			// result is returned. A same-commit branch switch counts as a change.
			result, err := readTaskCheckout(t.Context(), f.Host, f.space.version, task.ID,
				func(context.Context, identity, savedTask) (string, error) {
					if change == "branch" {
						f.git("-C", dir, "checkout", "-qb", "other")
					} else {
						f.git("-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "other", "--allow-empty")
					}
					return "stale", nil
				})
			if err != errWorktreeChanged || result != "" {
				t.Fatalf("stale read escaped: %q, %v", result, err)
			}
			if _, err := worker.handle(t.Context(), prefix+"2\tcheck_checkout\t\t"); err != errWorktreeChanged {
				t.Fatal("worker allowed to continue")
			}
			raw := writeFrame("new/output.txt", nil, []byte("unauthorized"), false)
			if _, err := worker.handle(t.Context(), prefix+"3\twrite\t\t"+raw); err != errWorktreeChanged || !absent(filepath.Join(dir, "new")) {
				t.Fatal("direct write bypassed the host checkout guard")
			}
			if change == "commit" {
				if _, err := f.TaskChanges(t.Context(), f.space.version, task.ID); err != nil {
					t.Fatal("later review of an intentional commit failed", err)
				}
			}
		})
	}
}

func TestWorktreeReviewOnlyOwnIgnoredOutputs(t *testing.T) {
	f := worktreeRepo(t)
	task := f.startCopy(t, f.enqueue(t))
	worker := f.writer(t, task)
	first, last := []byte("first"), []byte("second")
	for _, frame := range []string{writeFrame("ignored.txt", nil, first, false), writeFrame("ignored.txt", first, last, true)} {
		if status, _ := worker.write(t.Context(), frame); status != "ok" {
			t.Fatalf("write returned %s", status)
		}
	}
	if err := os.WriteFile(filepath.Join(f.root.path, ".git", "info", "exclude"), []byte("other.txt\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(task.Checkout.Root, "other.txt"), []byte("unrelated"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := f.store.finish(task, taskResult{answer: "finished"}); err != nil {
		t.Fatal(err)
	}
	page, err := f.TaskChanges(t.Context(), f.space.version, task.ID)
	if err != nil || len(page.Files) != 1 || page.Files[0].Path != "ignored.txt" || !page.Files[0].IgnoredOutput {
		t.Fatal("wrong ignored file scope", err)
	}
	view, err := f.TaskInspect(t.Context(), f.space.version, task.ID, "ignored.txt")
	if err != nil || view.Before != "" || view.After != string(last) {
		t.Fatal("missing latest task output", err)
	}
	if _, err := f.TaskInspect(t.Context(), f.space.version, task.ID, "other.txt"); err != errFile {
		t.Fatal("unrelated ignored file exposed")
	}
	if err := os.WriteFile(filepath.Join(task.Checkout.Root, "ignored.txt"), []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	if view, err = f.TaskInspect(t.Context(), f.space.version, task.ID, "ignored.txt"); err != errConflict || view.After != "" {
		t.Fatal("replacement content exposed")
	}
	if err := os.Remove(f.store.path(task.ID + ".txt")); err != nil {
		t.Fatal(err)
	}
	selected, err := f.request(t, "list", task.ID)
	if err != nil || !selected.AnswerUnavailable || selected.Selected != task.ID || selected.Answer != "" {
		t.Fatal("missing answer blocked review")
	}
	raw, err := json.Marshal(selected)
	if err != nil || strings.Contains(string(raw), fingerprint(last)) || strings.Contains(string(raw), "ignored.txt") {
		t.Fatal("private receipt in task summary")
	}
	if _, err := f.request(t, "remove-worktree", task.ID); err != errWorktreeDirty {
		t.Fatal("ignored files did not block cleanup")
	}
}

func TestWorktreeMissingCopyOnlyUnlinksAfterApproval(t *testing.T) {
	f := worktreeRepo(t)
	task := f.enqueue(t)
	dir := f.provision(t, task)
	f.git("worktree", "remove", dir)
	if err := os.Rename(f.root.path, f.root.path+"-moved"); err != nil {
		t.Fatal(err)
	}
	f.space.folder = identity{}
	f.dialogs.Trash = func(string) error { t.Fatal("unexpected trash operation"); return nil }
	reappear := true
	f.dialogs.Confirm = func(_ context.Context, kind, _, path, _ string) bool {
		if kind != "task-forget-copy" || path != dir {
			t.Fatal("missing copy requires a separate confirmation")
		}
		if reappear {
			if err := os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
		}
		return true
	}
	if _, err := f.request(t, "remove-worktree", task.ID); err != errWorktreeMissing || absent(dir) {
		t.Fatal("a replacement folder appeared during approval")
	}
	reappear = false
	if err := os.Remove(dir); err != nil {
		t.Fatal(err)
	}
	if view, err := f.request(t, "remove-worktree", task.ID); err != nil || view.Items[0].Worktree.Attached {
		t.Fatal("could not release missing copy", err)
	}
	if _, err := f.request(t, "delete", task.ID); err != nil {
		t.Fatal(err)
	}
}

func TestWorktreeRemovalRecovery(t *testing.T) {
	f := worktreeRepo(t)
	task := f.enqueue(t)
	dir := f.provision(t, task)
	q, err := f.store.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	stage := q.Items[0].retiringPath()
	originalTrash := f.dialogs.Trash
	f.dialogs.Trash = func(path string) error {
		if path != stage || !absent(dir) {
			t.Fatal("trash called on live checkout")
		}
		return os.ErrPermission
	}
	if _, err := f.request(t, "remove-worktree", task.ID); err != errWorktree || absent(dir) || !absent(stage) {
		t.Fatal("trash failure did not restore checkout", err)
	}
	f.dialogs.Trash = originalTrash
	// Simulate an interrupted cleanup with an editor save in the moved folder.
	f.git("worktree", "move", dir, stage)
	if err := os.WriteFile(filepath.Join(stage, "ignored.txt"), []byte("late"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := f.request(t, "remove-worktree", task.ID); err != errWorktreeDirty {
		t.Fatal("interrupted cleanup discarded an ignored file", err)
	}
	if data, err := os.ReadFile(filepath.Join(dir, "ignored.txt")); err != nil || string(data) != "late" || !absent(stage) {
		t.Fatal("editor save unavailable at the original path")
	}
	if err := os.Remove(filepath.Join(dir, "ignored.txt")); err != nil {
		t.Fatal(err)
	}
	if _, err := f.request(t, "remove-worktree", task.ID); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(f.git("worktree", "list", "--porcelain"), task.ID) || f.git("rev-parse", task.Worktree.Branch) != task.Worktree.Base {
		t.Fatal("cleanup should unregister the worktree and keep the branch")
	}
}
