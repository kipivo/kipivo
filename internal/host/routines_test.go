package host

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func sampleRoutine(now int64) savedRoutine {
	return savedRoutine{
		Routine:    Routine{ID: randomID(), Version: randomID(), Title: "Digest", Project: "sample", Provider: "confirmed", Model: "Fixture", Schedule: Schedule{Kind: "interval", Zone: "UTC", Interval: 10, Weekdays: []int{}}, Next: now},
		projectRef: projectRef{Root: "private", Key: "key"}, Owner: "guest", Goal: "Read {{project}} on {{date}}",
	}
}

func TestInvalidScheduleRejectedBeforeConsent(t *testing.T) {
	h := reviewHost(t)
	h.space.sources.profiles = []Profile{{ID: "chosen", Name: "Fixture", BaseURL: "http://localhost"}}
	h.dialogs.Confirm = func(context.Context, string, string, string, string) bool {
		t.Fatal("invalid schedule reached native confirmation")
		return false
	}
	rev := h.space.version
	for _, rule := range []Schedule{
		{Kind: "daily", Zone: "+08:00"},
		{Kind: "daily", Zone: "Mars/Kipivo"},
		{Kind: "weekly", Zone: "UTC", Weekdays: []int{7}},
	} {
		if _, err := h.PreviewSchedule(rev, rule); err != errInvalid {
			t.Errorf("preview of %+v returned %v", rule, err)
		}
		request := TaskRequest{Action: "routine-save", Title: "Report", Provider: "chosen", Goal: "Daily digest", Schedule: &rule}
		if _, err := h.Tasks(t.Context(), rev, request); err != errInvalid {
			t.Errorf("save of %+v returned %v", rule, err)
		}
	}
}

func TestRoutineConsentIsolationAndEdits(t *testing.T) {
	h := reviewHost(t)
	h.space.sources.profiles = []Profile{{ID: "chosen", Name: "Fixture", BaseURL: "http://localhost"}}
	d, err := h.runtime.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	if err := d.edit(func(q *queue) (bool, error) { q.Paused = true; return true, nil }); err != nil {
		t.Fatal(err)
	}
	rev := h.space.version
	call := func(r TaskRequest) (TaskList, error) { return h.Tasks(t.Context(), rev, r) }
	rule := Schedule{Kind: "weekdays", Minute: 540, Zone: "Asia/Shanghai"}
	request := TaskRequest{Action: "routine-save", Title: "Report", Provider: "chosen", Goal: "Daily digest", Locale: "zh-CN", Schedule: &rule, RunAfterQuit: true}
	preview, err := h.PreviewSchedule(rev, rule)
	if err != nil || len(preview) != 3 || preview[0] >= preview[1] || preview[1] >= preview[2] {
		t.Fatal("missing preview")
	}
	allow := false
	calls := 0
	h.dialogs.Confirm = func(_ context.Context, kind, locale, path, details string) bool {
		calls++
		if kind != "routine" || locale != "zh-CN" || path != h.space.folder.path || !strings.Contains(details, "09:00") || !strings.Contains(details, "Asia/Shanghai") || !strings.Contains(details, "http://localhost") || !strings.Contains(details, "Daily digest") {
			t.Fatal("consent omitted the approved plan")
		}
		return allow
	}
	if _, err := call(request); err != errAccess {
		t.Fatal("draft bypassed confirmation")
	}
	if v, err := call(TaskRequest{Action: "list"}); err != nil || len(v.Routines) > 0 || len(v.Items) > 0 {
		t.Fatal("canceled approval changed queue")
	}
	request.Worktree = true
	if _, err := call(request); err != errInvalid {
		t.Fatal("accepted recurring write grant")
	}
	request.Worktree = false
	allow = true
	view, err := call(request)
	if err != nil || len(view.Routines) != 1 || len(view.Items) > 0 || calls != 2 {
		t.Fatalf("invalid save %v", err)
	}
	plan := view.Routines[0]
	raw, _ := json.Marshal(view)
	if strings.Contains(string(raw), h.space.folder.path) || strings.Contains(string(raw), request.Goal) {
		t.Fatal("list exposed private inputs")
	}
	if plan.Next != preview[0] {
		t.Fatal("schedule preview differed from worker")
	}
	ref := TaskRequest{Action: "routine-open", ID: plan.ID, Version: plan.Version, Locale: "zh-CN"}
	if v, err := call(ref); err != nil || v.Goal != request.Goal {
		t.Fatal("draft missing")
	}
	h.auth.accountID = "other"
	if _, err := call(ref); err != errGone {
		t.Fatal("another account read the routine")
	}
	h.auth.accountID = legacyLocalOwner
	ref.Action = "routine-pause"
	paused, err := call(ref)
	if err != nil || !paused.Routines[0].Paused || paused.Routines[0].Next != 0 {
		t.Fatal("pause failed")
	}
	ref.Action = "routine-resume"
	if _, err := call(ref); err != errGone {
		t.Fatal("stale plan accepted")
	}
	ref.Version = paused.Routines[0].Version
	ref.RunAfterQuit = true
	if _, err := call(ref); err != errInvalid || calls != 2 {
		t.Fatal("resuming a routine must not grant new unattended access")
	}
	ref.RunAfterQuit = false
	enabled, err := call(ref)
	if err != nil || enabled.Routines[0].Paused || calls != 3 {
		t.Fatal("resume did not reauthorize")
	}
	request.ID, request.Version = plan.ID, enabled.Routines[0].Version
	request.Title = "New name"
	h.dialogs.Confirm = func(_ context.Context, _, _, _, _ string) bool {
		if err := d.edit(func(q *queue) (bool, error) { q.Routines[0].pause(""); return true, nil }); err != nil {
			t.Fatal(err)
		}
		return true
	}
	if _, err := call(request); err != errGone {
		t.Fatal("stale confirmation overwrote another window")
	}
	view, err = call(TaskRequest{Action: "list"})
	if err != nil || !view.Routines[0].Paused || view.Routines[0].Title != plan.Title {
		t.Fatal("lost concurrent update")
	}
	ref.Action, ref.Version = "routine-delete", view.Routines[0].Version
	if v, err := call(ref); err != nil || len(v.Routines) != 0 {
		t.Fatal("delete failed")
	}
}

func TestRoutineDispatchCatchUpAndRecovery(t *testing.T) {
	now := time.Date(2026, 4, 2, 9, 5, 0, 0, time.UTC).UnixMilli()
	for _, skip := range []bool{false, true} {
		plan := sampleRoutine(now - 125*60_000)
		plan.Schedule.SkipMissed = skip
		q := queue{Routines: []savedRoutine{plan}}
		if !q.needsWorker() || q.pause("someone") != errOtherOwner || !q.dispatchRoutine(now, activeWindows{"guest": true}) || q.Routines[0].Next != now+5*60_000 || q.dispatchRoutine(now, activeWindows{"guest": true}) {
			t.Fatal("missed slots must be coalesced with the original phase")
		}
		if skip {
			if len(q.Items) != 0 || q.Routines[0].Skipped != plan.Next {
				t.Fatal("skip policy replayed a missed slot")
			}
			continue
		}
		run, wait := q.claim(now, activeWindows{"guest": true})
		if run == nil || run.Worktree != nil || run.Goal != "Read sample on 2026-04-02" || run.Start != plan.Next || wait != 0 {
			t.Fatal("incorrect read-only slot")
		}
		if _, err := q.addRun(plan, now, now); err != errTask {
			t.Fatal("overlapping manual run")
		}
		if !q.recoverInterrupted() || !q.Items[0].Unread || q.Items[0].Status != taskInterrupted || q.dispatchRoutine(now, activeWindows{"guest": true}) {
			t.Fatal("replayed a possibly billed request")
		}
		q.completeRun(*run, now+6*60_000)
		if q.Routines[0].Next != now+15*60_000 {
			t.Fatal("long run immediately repeated")
		}
		run.fail(errConfig.Error())
		q.completeRun(*run, now)
		if !q.Routines[0].Paused || q.Routines[0].Error != errConfig.Error() || q.needsWorker() {
			t.Fatal("profile error must stop future runs")
		}
	}
}

func TestRoutineMissingZonePausesOnlyAffectedPlan(t *testing.T) {
	now := time.Date(2026, 4, 2, 9, 5, 0, 0, time.UTC).UnixMilli()
	plan := sampleRoutine(now)
	plan.Schedule.Zone = "Mars/Kipivo"
	q := queue{Routines: []savedRoutine{plan, sampleRoutine(now + 1)}}
	if !q.validLibrary() {
		t.Fatal("unavailable time zone blocked reading the queue")
	}
	if !q.dispatchRoutine(now, activeWindows{"guest": true}) {
		t.Fatal("failed to handle invalid time zone")
	}
	if r := q.Routines[0]; !r.Paused || r.Error != errInvalid.Error() || r.Next != 0 {
		t.Fatal("invalid schedule must pause with INVALID_INPUT")
	}
	if q.Routines[1].Paused || q.Routines[1].Next != now+1 || len(q.Items) != 0 || !q.validLibrary() {
		t.Fatal("invalid schedule affected another plan or created work")
	}
}

func TestRoutineWorkerAtomicClaimAndNotices(t *testing.T) {
	h := reviewHost(t)
	h.connectTaskWindow()
	d, err := h.runtime.taskStore()
	if err != nil {
		t.Fatal(err)
	}
	plan := sampleRoutine(time.Now().UnixMilli() - 10)
	if err := d.edit(func(q *queue) (bool, error) { q.Routines = []savedRoutine{plan}; return true, nil }); err != nil {
		t.Fatal(err)
	}
	worker := taskWorker{store: d}
	run, wait, err := worker.claim(true, func() { t.Fatal("released active plan") })
	if err != nil || run == nil || wait != 0 {
		t.Fatalf("claim failed %v", err)
	}
	loaded, err := d.snapshot()
	if err != nil || loaded.Routines[0].Next <= plan.Next || len(loaded.Items) != 1 || !loaded.running(*run) {
		t.Fatal("start and next trigger were not committed together")
	}
	if err := d.finish(*run, taskResult{answer: "result"}); err != nil {
		t.Fatal(err)
	}
	rev := h.space.version
	if n, err := h.UnreadTasks(rev); n != 1 || err != nil {
		t.Fatal("unread result missing")
	}
	if err := d.edit(func(q *queue) (bool, error) { q.Paused = true; return true, nil }); err != nil {
		t.Fatal(err)
	}
	h.auth.accountID = "other"
	if n, err := h.UnreadTasks(rev); n != 0 || err != nil {
		t.Fatal("badge leaked across owners")
	}
	h.auth.accountID = legacyLocalOwner
	v, err := h.Tasks(t.Context(), rev, TaskRequest{Action: "read", ID: run.ID})
	if err != nil || v.Answer != "result" || v.Items[0].Unread {
		t.Fatal("notification did not open its result")
	}
	if n, err := h.UnreadTasks(rev); n != 0 || err != nil {
		t.Fatal("read marker not persisted")
	}
	if err := d.edit(func(q *queue) (bool, error) {
		q.Items[0].Unread = true
		q.Items[0].Finished = 30
		_, err := q.apply("guest", TaskRequest{Action: "read-all", ReadThrough: 29}, savedTask{})
		if err != nil || !q.Items[0].Unread {
			t.Fatal("marked an unseen result read")
		}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	v, err = h.Tasks(t.Context(), rev, TaskRequest{Action: "read-all", ReadThrough: 30})
	if err != nil || v.Items[0].Unread {
		t.Fatal("read all failed")
	}
}

func TestRoutineRetentionAndTemplates(t *testing.T) {
	d := taskStore(t.TempDir())
	now := time.Now().UnixMilli()
	r := sampleRoutine(now)
	var first string
	for n := 0; n <= maxRunsPerRoutine; n++ {
		if err := d.edit(func(q *queue) (bool, error) {
			i, err := q.addRun(r, now, now)
			if err != nil {
				return false, err
			}
			q.Items[i].mark(taskDone)
			if n == 0 {
				first = q.Items[i].ID
				if err := d.saveAnswer(first, "old"); err != nil {
					t.Fatal(err)
				}
			}
			return true, nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	q, err := d.snapshot()
	if err != nil || len(q.Items) != maxRunsPerRoutine || q.index("guest", first) != -1 {
		t.Fatal("unbounded run history")
	}
	if _, err := os.Stat(d.path(first + ".txt")); !os.IsNotExist(err) {
		t.Fatal("rotated answer still on disk")
	}
	for range maxOwnerTasks {
		if _, err := q.enqueue("guest", savedTask{Owner: "guest"}); err != nil {
			t.Fatal("routine history displaced ordinary tasks")
		}
	}
	request := TaskRequest{Action: "template-save", Title: "Weekly", Goal: "Read $ARGUMENTS on {{date}}", Provider: "must-not-persist"}
	if _, _, changed, err := q.applyTemplate("guest", request); !changed || err != nil {
		t.Fatal("template save failed")
	}
	template := q.Templates[0]
	raw, _ := json.Marshal(template)
	if strings.Contains(string(raw), request.Provider) || len(q.list("someone").Templates) > 0 {
		t.Fatal("template carried an identity or crossed accounts")
	}
	request.ID, request.Version, request.Action = template.ID, template.Version, "template-open"
	if _, _, _, err := q.applyTemplate("someone", request); err != errGone {
		t.Fatal("template exposed to another owner")
	}
	if _, goal, dirty, err := q.applyTemplate("guest", request); err != nil || dirty || goal != template.Goal {
		t.Fatal("template open lost instruction")
	}
	request.Action = "template-delete"
	if _, _, _, err := q.applyTemplate("guest", request); err != nil || len(q.Templates) > 0 {
		t.Fatal("template not deleted")
	}
}

func TestRoutineIdleWakeOnQueueReplacement(t *testing.T) {
	store := taskStore(t.TempDir())
	holdTaskWindow(t, store, "guest")
	worker := taskWorker{store: store}
	if err := store.edit(func(q *queue) (bool, error) {
		q.Routines = []savedRoutine{sampleRoutine(time.Now().Add(24 * time.Hour).UnixMilli())}
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	released := func() { t.Fatal("lost active service") }
	notices := store.subscribe()
	defer notices.close()
	for i := 0; i < 2; i++ {
		next, wait, err := worker.claim(i == 0, released)
		if err != nil || wait != time.Minute || next != nil || notices.watch == nil {
			t.Fatal("future plan should sleep")
		}
	}
	id := randomID()
	if err := store.edit(func(q *queue) (bool, error) {
		q.Items = append(q.Items, savedTask{Task: Task{ID: id, Status: taskQueued}, Owner: "guest"})
		return true, nil
	}); err != nil {
		t.Fatal(err)
	}
	if !notices.wait(t.Context(), 3*time.Second) {
		t.Fatal("atomic replacement did not wake the worker")
	}
	next, _, err := worker.claim(false, released)
	if err != nil || next == nil || next.ID != id {
		t.Fatal("idle optimization hid a new request")
	}
}

func TestRoutineOwnerPauseAndOneOffApproval(t *testing.T) {
	plan := sampleRoutine(time.Now().UnixMilli())
	q := queue{Routines: []savedRoutine{plan}}
	if err := q.pause(plan.Owner); err != nil {
		t.Fatal(err)
	}
	if _, err := q.apply("other", TaskRequest{Action: "start"}, savedTask{}); err != errOtherOwner || !q.Paused {
		t.Fatal("another account resumed a paused schedule")
	}
	if _, err := q.apply(plan.Owner, TaskRequest{Action: "start"}, savedTask{}); err != nil || q.Paused {
		t.Fatal("owner could not restart service")
	}
	h := reviewHost(t)
	h.space.sources.profiles = []Profile{{ID: "one", Name: "Test", BaseURL: "http://localhost"}}
	start := time.Now().Add(2 * time.Hour)
	asked := false
	h.dialogs.Confirm = func(_ context.Context, kind, _, _, detail string) bool {
		asked = kind == "task" && strings.Contains(detail, start.Format("2006-01-02 15:04")) && strings.Contains(detail, "Read sample") && strings.Contains(detail, "One off")
		return false
	}
	_, err := h.Tasks(t.Context(), h.space.version, TaskRequest{Action: "create", Title: "One off", Goal: "Read {{project}}", Provider: "one", Start: start.UnixMilli(), RunAfterQuit: true})
	if err != errAccess || !asked {
		t.Fatal("one-off draft confirmed without resolved goal and start")
	}
}

func TestRoutineOrderingAndVersion(t *testing.T) {
	now := time.Now().UnixMilli()
	r := sampleRoutine(now)
	t1 := savedTask{Task: Task{ID: randomID(), Status: taskQueued, Created: now - 1}, Owner: r.Owner}
	q := queue{Routines: []savedRoutine{r}, Items: []savedTask{t1}}
	if q.dispatchRoutine(now, activeWindows{"guest": true}) {
		t.Fatal("routine jumped ahead of queued work")
	}
	next, _ := q.claim(now, activeWindows{"guest": true})
	if next == nil || next.ID != t1.ID {
		t.Fatal("unexpected earlier claim")
	}
	q.Items[0].mark(taskDone)
	if !q.dispatchRoutine(now, activeWindows{"guest": true}) || len(q.Items) != 2 {
		t.Fatal("routine lost its due slot")
	}
	if _, _, _, err := q.applyLibrary(r.Owner, TaskRequest{Action: "routine-delete", ID: r.ID, Version: r.Version}, savedTask{}, now); err != errTask {
		t.Fatal("deleted a plan with pending work")
	}
	if _, _, _, err := q.applyLibrary(r.Owner, TaskRequest{Action: "routine-pause", ID: r.ID, Version: r.Version}, savedTask{}, now); err != nil {
		t.Fatal(err)
	}
	if !q.Routines[0].Paused || q.Routines[0].Next != 0 || q.Routines[0].Version == r.Version {
		t.Fatal("no version change on pause")
	}
}
