package host

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBatchBaselineFrames(t *testing.T) {
	names := []string{"a", "b"}
	const a = "a\x00deleted\x00before\n\x00"
	const b = "b\x00worktree\x00\x00"
	good, err := parseBaselines([]byte(a+b), names)
	if err != nil || len(good) != 2 || string(good[0]) != "deleted\x00before\n" || string(good[1]) != "worktree\x00" {
		t.Fatal("invalid decoded baselines", err)
	}
	for _, bad := range []string{a, b + a, a + a, a + b + "\x00", a + b[:len(b)-1], a + "b\x00unknown\x00\x00", a + "b\x00worktree\x00\xff\x00", a + "b\x00deleted\x00" + strings.Repeat("\n", maxViewLines+1) + "\x00"} {
		if got, err := parseBaselines([]byte(bad), names); err == nil || got != nil {
			t.Fatal("accepted malformed or partial baseline group")
		}
	}
}

func TestTaskViewRejectsUnexpectedOutput(t *testing.T) {
	header := "branch\x001\x00main\x00012345678901\x000\x000\x00"
	for _, bad := range []string{"", "\x00\x00\x00\x02" + header, "\x00\x00\x00\x01" + header + "?? other\x00", "\x00\x00\x00\x01" + header + " M a\x00", "\x00\x00\x00\x02" + header + "?? b\x00?? a\x00", "\x00\x00\x00\x01" + header + "?? a\x00?? a\x00"} {
		if _, err := parseTaskView([]byte(bad), []string{"a", "b"}); err == nil {
			t.Fatal("invalid output prefix")
		}
	}
}

func TestWorktreeGroupedReferences(t *testing.T) {
	f := worktreeRepo(t)
	task := f.startCopy(t, f.enqueue(t))
	w := f.writer(t, task)
	if status, _ := w.write(t.Context(), writeFrame("ignored.txt", nil, []byte("task receipt"), false)); status != "ok" {
		t.Fatal(status)
	}
	for _, dir := range []string{f.root.path, task.Checkout.Root} {
		prefix := "foreground "
		if dir == task.Checkout.Root {
			prefix = "copy "
		}
		for _, file := range []string{"sample.txt", "added.txt"} {
			if err := os.WriteFile(filepath.Join(dir, file), []byte(prefix+file+"\n"), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := f.store.finish(task, taskResult{answer: "finished"}); err != nil {
		t.Fatal(err)
	}
	ctx, rev := t.Context(), f.space.version
	var refs []FileReference
	for _, file := range []string{"sample.txt", "added.txt", "ignored.txt"} {
		if file != "ignored.txt" {
			view, err := f.Inspect(ctx, rev, file)
			if err != nil {
				t.Fatal(err)
			}
			refs = append(refs, FileReference{Path: file, Version: view.Stamp, Side: "after", Start: 1, End: 1})
		}
		view, err := f.TaskInspect(ctx, rev, task.ID, file)
		if err != nil {
			t.Fatal(err)
		}
		refs = append(refs, FileReference{Path: file, Version: view.Stamp, Side: "after", TaskID: task.ID, Start: 1, End: 1})
	}
	refs = append(refs, refs[1])
	refs[len(refs)-1].Side = "before"
	prompt, err := f.referencePrompt(ctx, rev, refs)
	if err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"foreground sample.txt", "copy sample.txt", "foreground added.txt", "copy added.txt", "task receipt", "committed"} {
		_, rest, ok := strings.Cut(prompt, text)
		if !ok {
			t.Fatal("missing or reordered quote", text)
		}
		prompt = rest
	}
	refs[1].Version = refs[0].Version
	if got, err := f.referencePrompt(ctx, rev, refs); err != errReferenceChanged || got != "" {
		t.Fatal("accepted mismatched checkout stamps", err)
	}
}
