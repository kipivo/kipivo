package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo/internal/host"
)

// Exercise the same detached entry point when os.Executable is the test binary.
func init() {
	if len(os.Args) == 2 && os.Args[1] == host.ServiceFlag {
		main()
		os.Exit(0)
	}
}
func testProfile(root string) string {
	name := "development"
	if os.Getenv("TEST_BUNDLE") != "" {
		name = "desktop"
	}
	return filepath.Join(root, ".kipivo", name)
}

func TestDetachedTasks(t *testing.T) {
	r, dir := fixtureRuntime(t)
	r.Profile = testProfile(filepath.Dir(dir))
	var calls atomic.Int32
	fired := make(chan struct{}, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Tools    []struct{ Function struct{ Name string } }
			Messages []struct {
				Role    string
				Content json.RawMessage
			}
		}
		if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body) != nil || len(body.Messages) == 0 {
			t.Error("missing model request")
			return
		}
		names := make([]string, 0, len(body.Tools))
		for _, v := range body.Tools {
			names = append(names, v.Function.Name)
		}
		slices.Sort(names)
		if !slices.Equal(names, readOnlyToolNames()) {
			t.Error("inherited foreground tool")
		}
		if !strings.Contains(string(body.Messages[len(body.Messages)-1].Content), "detached task") {
			t.Error("unexpected task context")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if calls.Add(1) == 2 {
			fired <- struct{}{}
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
			case <-time.After(6 * time.Second):
				t.Error("cancel did not reach model")
			}
			return
		}
		io.WriteString(w, "data: {\"id\":\"test\",\"model\":\"sample\",\"object\":\"chat.completion.chunk\",\"created\":1,\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"Saved local answer\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	h, s := testHost(t, r, dir, true)
	s, err := h.Provider(ctx, s.Revision, fixtureProfile(srv.URL))
	check(t, err)
	s, err = h.Grant(ctx, s.Revision, host.Grant{Kind: "write", Enabled: true})
	check(t, err)
	profile := s.Active.Source
	do := func(action, id string, start int64) host.TaskList {
		t.Helper()
		result, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: action, ID: id, RunAfterQuit: action == "create", Title: "Standalone", Goal: "detached task", Start: start, Provider: profile})
		check(t, err)
		return result
	}
	wait := func(id, status string) host.TaskList {
		t.Helper()
		for ctx.Err() == nil {
			view := do("list", id, 0)
			for _, item := range view.Items {
				if item.ID == id {
					if item.Status == status {
						return view
					}
					if item.Status == "failed" || item.Status == "interrupted" {
						t.Fatalf("task %s %s", item.Status, item.Error)
					}
				}
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatal("worker never reached expected status")
		return host.TaskList{}
	}
	do("pause", "", 0)
	queued := do("create", "", time.Now().Add(650*time.Millisecond).UnixMilli())
	if len(queued.Items) != 1 || !queued.Paused || queued.Running {
		t.Fatal("paused queue")
	}
	do("start", "", 0)
	h.Close()
	// Do not reconnect a desktop until the detached process itself saves the result.
	result := filepath.Join(r.Profile, "tasks", queued.Selected+".txt")
	for ctx.Err() == nil {
		if info, err := os.Stat(result); err == nil {
			if info.Mode().Perm() != 0600 {
				t.Fatal("result is exposed")
			}
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	check(t, ctx.Err())
	h, s = testHost(t, r, dir, true)
	done := wait(queued.Selected, "done")
	if done.Goal != "detached task" || done.Answer != "Saved local answer" || s.History {
		t.Fatal("lost task result")
	}
	retry := do("retry", done.Selected, 0)
	if retry.Selected == done.Selected {
		t.Fatal("retry overwrote result")
	}
	select {
	case <-fired:
	case <-ctx.Done():
		t.Fatal("retry never ran")
	}
	do("cancel", retry.Selected, 0)
	wait(retry.Selected, "canceled")
	future := do("create", "", time.Now().Add(time.Minute).UnixMilli())
	do("cancel", future.Selected, 0)
	wait(future.Selected, "canceled")
	do("delete", retry.Selected, 0)
	do("delete", future.Selected, 0)
	if view := do("delete", done.Selected, 0); len(view.Items) > 0 {
		t.Fatal("task retained")
	}
	if _, err := os.Stat(result); !os.IsNotExist(err) {
		t.Fatal("result retained")
	}
	for ctx.Err() == nil && do("list", "", 0).Running {
		time.Sleep(80 * time.Millisecond)
	}
	if ctx.Err() != nil || calls.Load() != 2 {
		t.Fatal("worker did not stop exactly once")
	}
}

func TestTaskConsent(t *testing.T) {
	r, dir := fixtureRuntime(t)
	ctx := t.Context()
	h, s := testHost(t, r, dir, false)
	s, err := h.Provider(ctx, s.Revision, fixtureProfile("http://127.0.0.1:4010"))
	check(t, err)
	for _, req := range []host.TaskRequest{
		{Action: "create", Provider: "codex", Goal: "no prompt", Title: "invalid"},
		{Action: "create", Provider: s.Active.Source, Goal: "no prompt", Title: "invalid", RunAfterQuit: true},
	} {
		if _, err := h.Tasks(ctx, s.Revision, req); err == nil {
			t.Fatal("consent or profile bypassed")
		}
	}
	v, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "list"})
	check(t, err)
	if len(v.Items) != 0 {
		t.Fatal("unauthorized task queued")
	}
}

func worktreeProject(t *testing.T) (host.Runtime, string) {
	t.Helper()
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("Git is required to prepare a worktree fixture")
	}
	r, dir := fixtureRuntime(t)
	r.Profile = testProfile(filepath.Dir(dir))
	for _, args := range [][]string{{"init", "-q"}, {"add", "sample.txt"}, {"-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture"}} {
		cmd := exec.Command(git, args...)
		cmd.Dir = dir
		cmd.Env = []string{"HOME=" + filepath.Dir(dir), "GIT_CONFIG_NOSYSTEM=1", "PATH=" + filepath.Dir(git)}
		check(t, cmd.Run())
	}
	return r, dir
}

// Use the detached executable and actual Pi write frames. Only the model
// endpoint is a fixture. The source working copy contains a conflicting edit.
func TestDetachedWorktreeTask(t *testing.T) {
	r, dir := worktreeProject(t)
	check(t, os.WriteFile(filepath.Join(dir, "sample.txt"), []byte("my unfinished edit"), 0600))
	server := fakeProvider(t, "worktree")
	defer server.Close()
	h, s := testHost(t, r, dir, true)
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	s, err := h.Provider(ctx, s.Revision, fixtureProfile(server.URL))
	check(t, err)
	view, err := h.Tasks(ctx, s.Revision, host.TaskRequest{
		Action: "create", Worktree: true, Title: "Isolated edit", Goal: "Update the sample", Provider: s.Active.Source,
	})
	check(t, err)
	id := view.Selected
	for {
		check(t, ctx.Err())
		view, err = h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "list", ID: id})
		check(t, err)
		task := view.Items[0]
		if task.Status == "failed" || task.Status == "interrupted" {
			t.Fatalf("worktree failed: %s", task.Error)
		}
		if task.Status == "review" && !view.Running {
			if view.Answer != "sample complete" || task.Worktree == nil || !task.Worktree.Attached {
				t.Fatal("lost task answer or checkout")
			}
			break
		}
		time.Sleep(80 * time.Millisecond)
	}
	changes, err := h.TaskChanges(ctx, s.Revision, id)
	check(t, err)
	if len(changes.Files) != 2 || !changes.Summary.Worktree {
		t.Fatal("missing worktree edits")
	}
	for name, want := range map[string]string{"sample.txt": "edited fixture", "created.txt": "new fixture"} {
		diff, err := h.TaskInspect(ctx, s.Revision, id, name)
		check(t, err)
		if diff.After != want || !strings.Contains(diff.Diff, "+"+want) {
			t.Fatal("wrong isolated file preview")
		}
	}
	if _, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "remove-worktree", ID: id}); err == nil || err.Error() != "WORKTREE_DIRTY" {
		t.Fatal("attempted to remove an unreviewed edit")
	}
	data, err := os.ReadFile(filepath.Join(dir, "sample.txt"))
	check(t, err)
	if _, err := os.Stat(filepath.Join(dir, "created.txt")); !os.IsNotExist(err) || string(data) != "my unfinished edit" {
		t.Fatal("a detached task changed the foreground checkout")
	}
}

func TestDetachedWorktreeRetiredProfile(t *testing.T) {
	r, dir := worktreeProject(t)
	h, s := testHost(t, r, dir, true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	profile := fixtureProfile(server.URL)
	s, err := h.Provider(ctx, s.Revision, profile)
	check(t, err)
	// Freeze the queue to make the configuration change deterministic.
	act := func(action, id string) host.TaskList {
		t.Helper()
		list, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: action, ID: id})
		check(t, err)
		return list
	}
	act("pause", "")
	req := host.TaskRequest{Action: "create", Title: "Later", Goal: "Read", Provider: s.Active.Source, Worktree: true}
	list, err := h.Tasks(ctx, s.Revision, req)
	check(t, err)
	id := list.Selected
	profile.Name, profile.ID = "Replacement", req.Provider
	s, err = h.Provider(ctx, s.Revision, profile)
	check(t, err)
	act("start", "")
	for {
		check(t, ctx.Err())
		list = act("list", id)
		if !list.Running && list.Items[0].Status == "failed" {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	task := list.Items[0]
	if !list.NeedsProvider || task.Error != "KIPIVO_CONFIG" || task.Worktree == nil || task.Worktree.Attached || calls.Load() != 0 {
		t.Fatal("retired model was used or a checkout was created")
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(dir), ".kipivo-worktrees")); !os.IsNotExist(err) {
		t.Fatal("copy was allocated before checking the provider")
	}
	act("pause", "")
	req = host.TaskRequest{Action: "retry", ID: id}
	if _, err := h.Tasks(ctx, s.Revision, req); err == nil {
		t.Fatal("retired model silently replaced")
	}
	req.Provider = s.Active.Source
	list, err = h.Tasks(ctx, s.Revision, req)
	check(t, err)
	if list.Selected == id || list.Goal != "Read" || list.Items[0].Worktree == nil || list.Items[0].Model != "Replacement" || list.NeedsProvider {
		t.Fatal("retry lost the original request or explicit replacement")
	}
}

// Drive the same persistent service as a real calendar tick. Only the
// deadline in a stopped, private test profile is advanced by the fixture.
func TestDetachedRoutine(t *testing.T) {
	r, dir := fixtureRuntime(t)
	r.Profile = testProfile(filepath.Dir(dir))
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		var body struct {
			Tools    []struct{ Function struct{ Name string } }
			Messages []struct{ Content json.RawMessage }
		}
		if json.NewDecoder(io.LimitReader(req.Body, 1<<20)).Decode(&body) != nil || len(body.Messages) == 0 || !strings.Contains(string(body.Messages[len(body.Messages)-1].Content), "Digest sample-project") {
			t.Error("routine did not use its saved instruction")
			http.Error(w, "invalid", 400)
			return
		}
		if !strings.Contains(string(body.Messages[0].Content), "Read-only scheduled run in UTC") {
			t.Error("unexpected routine tool grants")
		}
		names := make([]string, 0, len(body.Tools))
		for _, v := range body.Tools {
			names = append(names, v.Function.Name)
		}
		slices.Sort(names)
		if !slices.Equal(names, readOnlyToolNames()) {
			t.Error("recurring task inherited a foreground tool")
		}
		calls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"id\":\"test\",\"model\":\"sample\",\"object\":\"chat.completion.chunk\",\"created\":1,\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"Routine result\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	h, s := testHost(t, r, dir, true)
	s, err := h.Provider(ctx, s.Revision, fixtureProfile(srv.URL))
	check(t, err)
	s, err = h.Grant(ctx, s.Revision, host.Grant{Kind: "write", Enabled: true})
	check(t, err)
	call := func(request host.TaskRequest) host.TaskList {
		t.Helper()
		v, err := h.Tasks(ctx, s.Revision, request)
		check(t, err)
		return v
	}
	call(host.TaskRequest{Action: "pause"})
	v := call(host.TaskRequest{Action: "routine-save", RunAfterQuit: true, Title: "Daily digest", Goal: "Digest {{project}}", Provider: s.Active.Source, Schedule: &host.Schedule{Kind: "interval", Zone: "UTC", Interval: 10}})
	if len(v.Routines) != 1 || v.Running || len(v.Items) > 0 {
		t.Fatal("unexpected work before confirmation deadline")
	}
	plan := v.Routines[0]
	qpath := filepath.Join(r.Profile, "tasks", "queue.json")
	raw, err := os.ReadFile(qpath)
	check(t, err)
	var q map[string]any
	check(t, json.Unmarshal(raw, &q))
	q["Routines"].([]any)[0].(map[string]any)["next"] = time.Now().Add(-31 * time.Minute).UnixMilli()
	raw, err = json.Marshal(q)
	check(t, err)
	check(t, os.WriteFile(qpath, raw, 0600))
	call(host.TaskRequest{Action: "start"})
	h.Close()
	// The service must finish without an open desktop, then sleep until
	// the next slot. Reopening must not dispatch the missed slots again.
	for ctx.Err() == nil {
		results, err := filepath.Glob(filepath.Join(r.Profile, "tasks", "*.txt"))
		check(t, err)
		if len(results) > 0 {
			break
		}
		time.Sleep(80 * time.Millisecond)
	}
	check(t, ctx.Err())
	h, s = testHost(t, r, dir, true)
	v = call(host.TaskRequest{Action: "list"})
	if len(v.Items) != 1 || v.Items[0].RoutineID != plan.ID || !v.Items[0].Unread || v.Routines[0].Next <= time.Now().UnixMilli() || v.Items[0].Worktree != nil {
		t.Fatal("unexpected run history after restart")
	}
	result := call(host.TaskRequest{Action: "read", ID: v.Items[0].ID})
	if result.Answer != "Routine result" || result.Items[0].Unread {
		t.Fatal("notice failed to open the saved result")
	}
	v = call(host.TaskRequest{Action: "routine-delete", ID: plan.ID, Version: plan.Version})
	if len(v.Items) != 1 || len(v.Routines) != 0 {
		t.Fatal("deleting schedule removed prior results")
	}
	for ctx.Err() == nil && call(host.TaskRequest{Action: "list"}).Running {
		time.Sleep(80 * time.Millisecond)
	}
	check(t, ctx.Err())
	if calls.Load() != 1 {
		t.Fatal("replayed missed runs")
	}
}

// A real worker must interrupt an in-flight request on last-window close,
// leave the next item queued, and never replay the interrupted request.
func TestDesktopBoundTasks(t *testing.T) {
	r, dir := fixtureRuntime(t)
	r.Profile = testProfile(filepath.Dir(dir))
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	var calls atomic.Int32
	started, stopped := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		_, _ = io.Copy(io.Discard, req.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		switch calls.Add(1) {
		case 1:
			w.(http.Flusher).Flush()
			close(started)
			select {
			case <-req.Context().Done():
				close(stopped)
			case <-ctx.Done():
			}
		case 2:
			io.WriteString(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"Waited for the desktop\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		default:
			t.Error("task was replayed")
			w.WriteHeader(http.StatusConflict)
		}
	}))
	defer server.Close()
	defer cancel()
	h, s := testHost(t, r, dir, true)
	s, err := h.Provider(ctx, s.Revision, fixtureProfile(server.URL))
	check(t, err)
	create := func() string {
		v, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "create", Title: "Test", Goal: "Read", Provider: s.Active.Source})
		check(t, err)
		return v.Selected
	}
	first := create()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("worker did not connect")
	}
	second := create()
	h.Close()
	select {
	case <-stopped:
	case <-ctx.Done():
		t.Fatal("request survived the last window")
	}
	// Observe committed state without opening another window.
	for {
		check(t, ctx.Err())
		raw, err := os.ReadFile(filepath.Join(r.Profile, "tasks", "queue.json"))
		check(t, err)
		var q struct{ Items []host.Task }
		check(t, json.Unmarshal(raw, &q))
		if len(q.Items) != 2 || q.Items[0].ID != first || q.Items[1].ID != second || q.Items[1].Status != "queued" || calls.Load() != 1 {
			t.Fatal("second job ran on exit")
		}
		if q.Items[0].Status == "interrupted" {
			break
		}
		time.Sleep(40 * time.Millisecond)
	}
	h, s = testHost(t, r, dir, true)
	for {
		check(t, ctx.Err())
		v, err := h.Tasks(ctx, s.Revision, host.TaskRequest{Action: "list", ID: second})
		check(t, err)
		if v.Items[0].Status == "done" && !v.Running {
			if v.Answer != "Waited for the desktop" || v.Items[1].Status != "interrupted" || calls.Load() != 2 {
				t.Fatal("unexpected recovery")
			}
			break
		}
		if v.Items[0].Status == "failed" {
			t.Fatalf("second task failed (%s)", v.Items[0].Error)
		}
		time.Sleep(60 * time.Millisecond)
	}
}
