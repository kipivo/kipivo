package host

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const sampleDiff = "--- a/data.txt\n+++ b/data.txt\n@@ -1 +1 @@\n-before\n+approved\n"

func reviewHost(t *testing.T) *Host {
	t.Helper()
	temp := t.TempDir()
	r := Runtime{Profile: filepath.Join(temp, ".kipivo", "test")}
	dir := filepath.Join(temp, "sample")
	if ensureProfile(r.Profile) != nil || os.Mkdir(dir, 0700) != nil {
		t.Fatal("fixture setup")
	}
	h := localTestHost(r, Dialogs{Confirm: func(context.Context, string, string, string, string) bool { return true }})
	var err error
	h.space.folder, err = project(dir, r.Profile)
	if err != nil {
		t.Fatal(err)
	}
	h.space.startChat("")
	t.Cleanup(h.Close)
	return h
}

func TestProjectReadDiscardsStaleResults(t *testing.T) {
	for _, change := range []string{"switch", "replace"} {
		t.Run(change, func(t *testing.T) {
			h := reviewHost(t)
			rev := h.space.version
			want := errGone
			result, err := readProject(h, rev, func(folder identity) (Comparison, error) {
				if change == "switch" {
					next := t.TempDir()
					h.dialogs.Pick = func(context.Context, bool, string) (string, error) { return next, nil }
					if _, err := h.Choose(t.Context(), rev, "en"); err != nil {
						t.Fatalf("read locked the workspace: %v", err)
					}
				} else {
					want = errProject
					if err := os.Rename(folder.path, folder.path+"-moved"); err != nil {
						t.Fatal(err)
					}
					if err := os.Mkdir(folder.path, 0700); err != nil {
						t.Fatal(err)
					}
				}
				return Comparison{After: "stale"}, nil
			})
			if err != want || result != (Comparison{}) {
				t.Fatalf("stale project result was not discarded: %v", err)
			}
		})
	}
}

func TestInspectChanges(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	gitBin, err := exec.LookPath("git")
	if err != nil {
		t.Skip("Git is required to prepare the fixture")
	}
	write := func(name, text string) {
		if os.WriteFile(filepath.Join(h.space.folder.path, name), []byte(text), 0600) != nil {
			t.Fatal("fixture write")
		}
	}
	git := func(args ...string) {
		c := exec.Command(gitBin, args...)
		c.Env = []string{"HOME=" + t.TempDir(), "GIT_CONFIG_NOSYSTEM=1", "PATH=" + filepath.Dir(gitBin)}
		c.Dir = h.space.folder.path
		if c.Run() != nil {
			t.Fatal("fixture git " + args[0])
		}
	}
	git("init", "-q")
	git("config", "core.autocrlf", "false")
	write("data.txt", "one\n")
	write("deleted", "gone\n")
	write("clean", "same\n")
	write(".gitignore", "ignored\n")
	git("add", "--all")
	git("-c", "user.name=Example", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "fixture")
	write("data.txt", "staged\n")
	git("add", "data.txt")
	write("data.txt", "after\n")
	write("new file", "new\n")
	write(".env", "skip\n")
	write("file.key", "skip\n")
	write("ignored", "skip\n")
	if os.Remove(filepath.Join(h.space.folder.path, "deleted")) != nil {
		t.Fatal("fixture remove")
	}
	index := filepath.Join(h.space.folder.path, ".git", "index")
	original, err := os.ReadFile(index)
	if err != nil {
		t.Fatal(err)
	}
	// The host must not look up Git or honor ambient repository overrides.
	t.Setenv("PATH", t.TempDir())
	t.Setenv("GIT_DIR", t.TempDir())
	list, err := h.Changes(t.Context(), h.space.version)
	if err != nil || len(list.Files) != 3 {
		t.Fatalf("changes count %d, %v", len(list.Files), err)
	}
	if list.Summary == nil || list.Summary.Branch == "" || len(list.Summary.Head) != 12 || list.Summary.Detached || list.Summary.Unborn || list.Summary.Worktree {
		t.Fatalf("unexpected Git summary: %+v", list.Summary)
	}
	for _, c := range list.Files {
		d, err := h.Inspect(t.Context(), h.space.version, c.Path)
		if err != nil || d.Diff == "" {
			t.Fatal("missing comparison", err)
		}
		switch c.Path {
		case "data.txt":
			if c.Index != "M" || c.Work != "M" || d.Before != "one\n" || d.After != "after\n" {
				t.Fatal("HEAD comparison failed")
			}
		case "deleted":
			if d.After != "" || d.Before != "gone\n" {
				t.Fatal("deleted file missing")
			}
		case "new file":
			if d.Before != "" || d.After != "new\n" {
				t.Fatal("untracked file missing")
			}
		default:
			t.Fatal("private path included")
		}
	}
	for _, name := range []string{".env", "clean", "ignored", "file.key", "missing", "data.*", "../data.txt", ""} {
		if _, err := h.Inspect(t.Context(), h.space.version, name); err != errFile {
			t.Fatal("unlisted file exposed", err)
		}
	}
	if current, err := os.ReadFile(index); err != nil || !bytes.Equal(current, original) {
		t.Fatal("Git reads changed the index")
	}
	// The page authorizes names only. Recheck the changed path and HEAD on
	// every selection, even when the workspace revision has not advanced.
	write("new file", "changed again\n")
	if d, err := h.Inspect(t.Context(), h.space.version, "new file"); err != nil || d.After != "changed again\n" {
		t.Fatal("stale working copy", err)
	}
	git("add", "data.txt")
	git("-c", "user.name=Example", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "next")
	if _, err := h.Inspect(t.Context(), h.space.version, "data.txt"); err != errFile {
		t.Fatal("clean file remained visible", err)
	}
	write("data.txt", "further edits\n")
	if d, err := h.Inspect(t.Context(), h.space.version, "data.txt"); err != nil || d.Before != "after\n" {
		t.Fatal("stale HEAD", err)
	}
	git("mv", "clean", "renamed")
	git("rm", "--cached", "data.txt")
	git("add", "-N", "new file")
	if _, err := h.Inspect(t.Context(), h.space.version, "renamed"); err != errFile {
		t.Fatal("path was never shown", err)
	}
	list, err = h.Changes(t.Context(), h.space.version)
	if err != nil || len(list.Files) != 5 {
		t.Fatal("unexpected refresh", err)
	}
	want := map[string]string{"clean": "D ", "renamed": "A ", "data.txt": "D?", "new file": " A", "deleted": " D"}
	for _, file := range list.Files {
		if want[file.Path] != file.Index+file.Work {
			t.Fatal("incorrect staged or working status")
		}
		delete(want, file.Path)
	}
	if d, err := h.Inspect(t.Context(), h.space.version, "data.txt"); err != nil || d.Before != "after\n" || d.After != "further edits\n" {
		t.Fatal("recreated file lost one side", err)
	}
}

func TestGitPageIsScopedToTheProject(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	rev := h.space.version
	emptyRepository(t, h.space.folder.path)
	if err := os.WriteFile(filepath.Join(h.space.folder.path, "one"), []byte("one"), 0600); err != nil {
		t.Fatal(err)
	}
	if d, err := h.Inspect(t.Context(), rev, "one"); err != nil || d.After != "one" {
		t.Fatal("direct preview did not check the list", err)
	}
	next := t.TempDir()
	emptyRepository(t, next)
	if err := os.WriteFile(filepath.Join(next, "two"), []byte("two"), 0600); err != nil {
		t.Fatal(err)
	}
	h.dialogs.Pick = func(context.Context, bool, string) (string, error) { return next, nil }
	state, err := h.Choose(t.Context(), rev, "en")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.Inspect(t.Context(), rev, "one"); err != errGone {
		t.Fatal("stale selection accepted", err)
	}
	if d, err := h.Inspect(t.Context(), state.Revision, "two"); err != nil || d.After != "two" {
		t.Fatal("previous project list retained", err)
	}
}

func TestChangesLimitAndCancellation(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	rev := h.space.version
	if _, err := h.Changes(t.Context(), rev); err != errGit {
		t.Fatal("non-repository opened", err)
	}
	emptyRepository(t, h.space.folder.path)
	for i := 0; i < maxChanges; i++ {
		name := filepath.Join(h.space.folder.path, fmt.Sprintf("item-%03d", i))
		if err := os.WriteFile(name, []byte("test"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	list, err := h.Changes(t.Context(), rev)
	if err != nil || list.More || len(list.Files) != maxChanges {
		t.Fatal("unexpected full page", err)
	}
	if err := os.WriteFile(filepath.Join(h.space.folder.path, "last"), []byte("extra"), 0600); err != nil {
		t.Fatal(err)
	}
	list, err = h.Changes(t.Context(), rev)
	if err != nil || !list.More || len(list.Files) != maxChanges {
		t.Fatal("unexpected truncated page", err)
	}
	if _, err := h.Inspect(t.Context(), rev, "last"); err != errFile {
		t.Fatal("preview outside visible changes", err)
	}
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := h.Changes(cancelled, rev); err == nil {
		t.Fatal("ignored cancellation")
	}
	h.runtime.Core = ""
	if _, err := h.Changes(t.Context(), rev); err != errRuntime {
		t.Fatal("missing helper did not fail closed", err)
	}
}

// An unborn repository needs no Git installation in the packaged smoke test.
func emptyRepository(t *testing.T, root string) {
	t.Helper()
	for _, name := range []string{"objects", "refs/heads"} {
		if err := os.MkdirAll(filepath.Join(root, ".git", name), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, ".git", "HEAD"), []byte("ref: refs/heads/main\n"), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestParseChanges(t *testing.T) {
	for _, data := range []string{
		"\x00", " M test", "bad\x00", "   \x00", " M .env\x00", "?? ../file\x00", " M test\x00?? \xff\x00",
		"!! ignored\x00", "   clean\x00", "M? broken\x00", "U  invalid\x00",
	} {
		if got, err := parseChanges([]byte(data)); err != errGit || len(got.Files) != 0 {
			t.Fatal("invalid or partial change list accepted")
		}
	}
}

func TestParseAndReadGitSummary(t *testing.T) {
	for _, bad := range []string{
		"",
		"branch\x000\x00main\x00",
		"unknown\x000\x00main\x000123456789ab\x000\x000\x00",
		"branch\x002\x00main\x000123456789ab\x000\x000\x00",
		"branch\x000\x00main\x00short\x000\x000\x00",
		"branch\x000\x00main\nnext\x000123456789ab\x000\x000\x00",
		"detached\x000\x00main\x000123456789ab\x000\x000\x00",
		"unborn\x000\x00main\x000123456789ab\x000\x000\x00",
		"branch\x000\x00main\x000123456789ab\x00-1\x000\x00",
	} {
		if _, err := parseGitSummary([]byte(bad)); err != errGit {
			t.Fatalf("accepted invalid Git summary %q", bad)
		}
	}

	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	emptyRepository(t, h.space.folder.path)
	unborn, err := h.GitSummary(t.Context(), h.space.version)
	if err != nil || !unborn.Unborn || unborn.Branch != "main" || unborn.Head != "" || unborn.Worktree {
		t.Fatalf("unexpected unborn summary: %+v, err=%v", unborn, err)
	}

	gitBin, err := exec.LookPath("git")
	if err != nil {
		return
	}
	git := func(dir string, args ...string) {
		c := exec.Command(gitBin, args...)
		c.Env = []string{"HOME=" + t.TempDir(), "GIT_CONFIG_NOSYSTEM=1", "PATH=" + filepath.Dir(gitBin)}
		c.Dir = dir
		if out, err := c.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v (%s)", args, err, out)
		}
	}
	repoDir := filepath.Join(t.TempDir(), "primary")
	if err := os.MkdirAll(repoDir, 0700); err != nil {
		t.Fatal(err)
	}
	git(repoDir, "init", "-q", "-b", "canary")
	if err := os.WriteFile(filepath.Join(repoDir, "a.txt"), []byte("1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	git(repoDir, "add", "a.txt")
	git(repoDir, "-c", "user.name=Example", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "c1")
	git(repoDir, "update-ref", "refs/remotes/origin/canary", "HEAD")
	git(repoDir, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*")
	git(repoDir, "config", "branch.canary.remote", "origin")
	git(repoDir, "config", "branch.canary.merge", "refs/heads/canary")
	if err := os.WriteFile(filepath.Join(repoDir, "a.txt"), []byte("2\n"), 0600); err != nil {
		t.Fatal(err)
	}
	git(repoDir, "add", "a.txt")
	git(repoDir, "-c", "user.name=Example", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "c2")

	wtDir := filepath.Join(t.TempDir(), "linked-wt")
	git(repoDir, "worktree", "add", "-q", "--detach", wtDir, "HEAD")

	h.space.folder, err = project(repoDir, h.runtime.Profile)
	if err != nil {
		t.Fatal(err)
	}
	primarySummary, err := h.GitSummary(t.Context(), h.space.version)
	if err != nil || primarySummary.Branch != "canary" || primarySummary.Ahead != 1 || primarySummary.Behind != 0 || primarySummary.Worktree {
		t.Fatalf("unexpected primary summary: %+v, err=%v", primarySummary, err)
	}
	commits, err := h.GitLog(t.Context(), h.space.version)
	if err != nil || len(commits) != 2 || commits[0].Subject != "c2" || commits[1].Subject != "c1" {
		t.Fatalf("unexpected Git log: %+v, err=%v", commits, err)
	}

	h.space.folder, err = project(wtDir, h.runtime.Profile)
	if err != nil {
		t.Fatal(err)
	}
	wtSummary, err := h.GitSummary(t.Context(), h.space.version)
	if err != nil || !wtSummary.Worktree || !wtSummary.Detached || len(wtSummary.Head) != 12 {
		t.Fatalf("unexpected linked worktree summary: %+v, err=%v", wtSummary, err)
	}
}

func TestParseGitLog(t *testing.T) {
	data := []byte("0123456789ab\t1700000000\tExample\tAdd a feature\nabcdefabcdef\t1700000001\tReviewer\tFix a bug\n")
	commits, err := parseGitLog(data)
	if err != nil || len(commits) != 2 || commits[0].Subject != "Add a feature" || commits[1].Author != "Reviewer" {
		t.Fatalf("unexpected Git log: %+v, err=%v", commits, err)
	}
	for _, bad := range [][]byte{
		{},
		[]byte("0123456789ab\t1700000000\tExample\tmissing newline"),
		[]byte("0123456789zz\t1700000000\tExample\tbad oid\n"),
		[]byte("0123456789ab\t1700000000\tExample\tbad\tfield\n"),
		[]byte("0123456789ab\tnow\tExample\tbad time\n"),
		[]byte("0123456789ab\t1700000000\tExample\tbad\n\n"),
	} {
		if len(bad) == 0 {
			continue
		}
		if _, err := parseGitLog(bad); err != errGit {
			t.Fatalf("accepted invalid Git log %q", bad)
		}
	}
}

func TestParseGitCommit(t *testing.T) {
	data := []byte("C\t0123456789ab\t1700000000\tExample\tAdd a feature\t0\nF\tM\tmain.go\nF\tA\tdocs/readme.md\n")
	detail, err := parseGitCommit(data)
	if err != nil || detail.Commit.Subject != "Add a feature" || len(detail.Files) != 2 || detail.Files[1].Status != "A" {
		t.Fatalf("unexpected Git commit detail: %+v, err=%v", detail, err)
	}
	for _, bad := range [][]byte{
		[]byte("C\t0123456789ab\t1700000000\tExample\tmissing flag\n"),
		[]byte("C\t0123456789zz\t1700000000\tExample\tbad\t0\n"),
		[]byte("C\t0123456789ab\tnow\tExample\tbad\t0\n"),
		[]byte("C\t0123456789ab\t1700000000\tExample\tbad\t0\nF\tX\tmain.go\n"),
		[]byte("C\t0123456789ab\t1700000000\tExample\tbad\t0\nF\tM\t.env\n"),
	} {
		if _, err := parseGitCommit(bad); err != errGit {
			t.Fatalf("accepted invalid Git commit detail %q", bad)
		}
	}
}

func TestGitPathContract(t *testing.T) {
	h := reviewHost(t)
	h.runtime.Core = testCore(t)
	folder := h.space.folder
	emptyRepository(t, folder.path)
	fixture, err := os.ReadFile("../../tests/fixtures/sensitive-paths.json")
	if err != nil {
		t.Fatal(err)
	}
	var policy struct {
		BlockedNames, BlockedEnvExamples, BlockedExtensions, BlockedUnicodeExamples []string
	}
	if err := json.Unmarshal(fixture, &policy); err != nil {
		t.Fatal(err)
	}
	names := append(policy.BlockedNames, policy.BlockedEnvExamples...)
	names = append(names, policy.BlockedUnicodeExamples...)
	for _, ext := range policy.BlockedExtensions {
		names = append(names, "sample."+ext)
	}
	for _, name := range names {
		if reviewable(name) || reviewable("src/"+name) {
			t.Fatal("sensitive Git path allowed by host")
		}
		if name != ".git" {
			if err := os.WriteFile(filepath.Join(folder.path, name), []byte("fixture"), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	if data, err := h.runtime.gitRead(t.Context(), folder, ""); err != nil || len(data) != 0 {
		t.Fatal("sensitive path reached the Git pipe", err)
	}
	for _, query := range []FileQuery{{Mode: "directory"}, {Mode: "recent"}, {Mode: "name"}, {Mode: "content", Query: "fixture"}} {
		page, err := h.ProjectFiles(t.Context(), h.space.version, query)
		if err != nil || len(page.Entries) != 0 || page.Limited {
			t.Fatal("sensitive path reached the file panel", query.Mode, err)
		}
	}
	for _, query := range []CodeQuery{{Operation: "files"}, {Operation: "search", Query: "fixture"}} {
		page, err := h.Code(t.Context(), h.space.version, query)
		if err != nil || len(page.Locations) != 0 || page.Limited {
			t.Fatal("sensitive path reached a code query", query.Operation, err)
		}
	}
}

func TestReviewOnce(t *testing.T) {
	for _, kind := range []string{"apply", "changed", "race", "reject", "deny", "linked"} {
		t.Run(kind, func(t *testing.T) {
			h := reviewHost(t)
			path := filepath.Join(h.space.folder.path, "data.txt")
			write := func(text string) {
				if os.WriteFile(path, []byte(text), 0640) != nil {
					t.Fatal("fixture write")
				}
			}
			write("before\n")
			answer := "Here is the patch.\n```diff\n" + sampleDiff + "```\n"
			props, _ := proposals(answer)
			if len(props) != 1 {
				t.Fatal("invalid proposal count")
			}
			h.space.current.messages = []Exchange{{Answer: answer, Proposals: props}}
			req := PatchRequest{}
			v, err := h.Preview(h.space.version, req)
			if err != nil || v.After != "approved\n" || v.Diff != sampleDiff || v.Patch != sampleDiff {
				t.Fatal("preview failed", err)
			}
			req.Text = strings.Replace(v.Patch, "approved", "edited", 1)
			v, err = h.Preview(h.space.version, req)
			if err != nil || v.After != "edited\n" {
				t.Fatal("edited preview failed")
			}
			req.Stamp = v.Stamp
			if kind == "changed" {
				write("new\n")
			}
			if kind == "linked" {
				if os.Link(path, path+"2") != nil {
					t.Fatal("fixture link")
				}
			}
			if kind == "reject" {
				req.Reject = true
			}
			h.dialogs.Confirm = func(_ context.Context, action, locale, p, extra string) bool {
				if action != "apply" || p != path || kind == "reject" {
					t.Error("wrong confirmation")
				}
				if kind == "race" {
					write("new\n")
				}
				return kind != "deny"
			}
			next, err := h.Decide(t.Context(), h.space.version, req)
			expected := "before\n"
			switch kind {
			case "apply":
				expected = "edited\n"
				if err != nil || next.Messages[0].Proposals[0].Status != "applied" {
					t.Fatal("apply failed", err)
				}
			case "changed", "race":
				expected = "new\n"
				if err != errConflict {
					t.Error("accepted stale file")
				}
			case "linked":
				if err == nil {
					t.Error("accepted link")
				}
			case "reject":
				if err != nil || next.Messages[0].Proposals[0].Status != "rejected" {
					t.Error("no rejection")
				}
			}
			data, _ := os.ReadFile(path)
			if string(data) != expected || h.space.permissions.write {
				t.Fatal("unexpected file or access")
			}
			if kind == "apply" {
				if _, err := h.Decide(t.Context(), h.space.version, req); err == nil {
					t.Error("decision replayed")
				}
			}
		})
	}
}
func TestRefuseInvalidProposals(t *testing.T) {
	for _, name := range []string{"../data.txt", ".git/config", "src/.env", "/absolute", "x.pem", "secrets/id_ed25519", "folder/../path"} {
		if _, err := parsePatch(strings.ReplaceAll(sampleDiff, "data.txt", name)); err == nil {
			t.Error("invalid path accepted")
		}
	}
	if _, err := parsePatch(sampleDiff + sampleDiff); err == nil {
		t.Fatal("multi-file patch accepted")
	}
}
