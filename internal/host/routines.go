package host

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"kipivo/internal/schedule"
)

// Schedule keeps the WebView type name while sharing the calendar rule's JSON fields.
type Schedule schedule.Rule

func (s Schedule) next(after, anchor int64) (int64, error) {
	next, ok := schedule.Rule(s).Next(after, anchor)
	if !ok {
		return 0, errInvalid
	}
	return next, nil
}

// Read the authoritative instruction and project before asking for consent.
// The version is checked again inside the queue transaction after the dialog.
func (s taskService) prepareRoutine(ctx context.Context, r TaskRequest) (savedTask, error) {
	if r.Worktree || r.Start != 0 || r.ID == "" && (r.Action != "routine-save" || r.Version != "") {
		return savedTask{}, errInvalid
	}
	t := savedTask{Owner: s.owner, projectRef: s.folder.reference()}
	var rule Schedule
	if r.ID != "" {
		q, err := s.store.snapshot()
		if err != nil {
			return savedTask{}, err
		}
		i := q.routine(s.owner, r.ID)
		if i < 0 || q.Routines[i].Version != r.Version || q.hasRun(s.owner, r.ID) {
			return savedTask{}, errGone
		}
		old := q.Routines[i]
		t.projectRef = old.projectRef
		t.RunAfterQuit = old.RunAfterQuit
		t.Title, t.Goal, t.Provider = old.Title, old.Goal, old.Provider
		rule = old.Schedule
	}
	if r.Action == "routine-save" {
		if r.Schedule == nil {
			return savedTask{}, errInvalid
		}
		t.Title, t.Goal, t.Provider = strings.TrimSpace(r.Title), strings.TrimSpace(r.Goal), r.Provider
		rule = *r.Schedule
		t.RunAfterQuit = r.RunAfterQuit
	}
	dir, p, err := s.resolve(t, 0)
	if err != nil {
		return savedTask{}, err
	}
	if _, err := rule.next(time.Now().UnixMilli(), 0); err != nil {
		return savedTask{}, err
	}
	t.Project, t.Model = filepath.Base(dir.path), p.Name
	kind := "routine"
	detail := p.Name + " · " + p.BaseURL + "\n"
	if r.Action == "routine-run" {
		kind = "task"
	} else {
		detail += schedule.Rule(rule).Describe(r.Locale) + "\n"
	}
	detail = taskConsent(r.Locale, t.RunAfterQuit) + "\n" + detail + t.Title + "\n" + t.Goal
	if t.RunAfterQuit && (!s.dialogs.Confirm(ctx, kind, r.Locale, dir.path, detail) || ctx.Err() != nil) {
		return savedTask{}, errAccess
	}
	if !dir.valid() {
		return savedTask{}, errProject
	}
	return t, nil
}

func (q *queue) applyLibrary(owner string, r TaskRequest, approved savedTask, now int64) (int, string, bool, error) {
	if r.Worktree || r.Start != 0 {
		return -1, "", false, errInvalid
	}
	if strings.HasPrefix(r.Action, "template-") {
		return q.applyTemplate(owner, r)
	}
	i := q.routine(owner, r.ID)
	if r.ID != "" && (i < 0 || q.Routines[i].Version != r.Version) {
		return -1, "", false, errGone
	}
	if i < 0 && (r.Action != "routine-save" || r.Version != "") {
		return -1, "", false, errInvalid
	}
	if r.Action == "routine-open" {
		return -1, q.Routines[i].Goal, false, nil
	}
	if i >= 0 && q.hasRun(owner, r.ID) && r.Action != "routine-pause" {
		return -1, "", false, errTask
	}
	switch r.Action {
	case "routine-delete":
		q.Routines = slices.Delete(q.Routines, i, i+1)
	case "routine-pause":
		q.Routines[i].pause("")
	case "routine-run":
		if q.Paused || approved.Owner != owner {
			return -1, "", false, errTask
		}
		index, err := q.addRun(q.Routines[i], now, now)
		return index, "", err == nil, err
	case "routine-save", "routine-resume":
		if approved.Owner != owner || approved.Worktree != nil || !approved.validRequest(0) {
			return -1, "", false, errInvalid
		}
		var plan savedRoutine
		if i >= 0 {
			plan = q.Routines[i]
			if approved.projectRef != plan.projectRef {
				return -1, "", false, errGone
			}
		} else {
			count := 0
			for _, v := range q.Routines {
				if v.Owner == owner {
					count++
				}
			}
			if count >= maxRoutines || len(q.Routines) >= 4*maxRoutines {
				return -1, "", false, errLimit
			}
			plan.ID, plan.Owner, plan.projectRef = randomID(), owner, approved.projectRef
		}
		if r.Action == "routine-save" {
			if r.Schedule == nil {
				return -1, "", false, errInvalid
			}
			plan.Schedule = *r.Schedule
		}
		plan.Provider, plan.Model, plan.Title = approved.Provider, approved.Model, approved.Title
		plan.Goal, plan.Project = approved.Goal, approved.Project
		plan.RunAfterQuit = approved.RunAfterQuit
		plan.Version, plan.Paused, plan.Error, plan.Skipped = randomID(), false, "", 0
		next, err := plan.Schedule.next(now, 0)
		if err != nil {
			return -1, "", false, err
		}
		plan.Next = next
		if i < 0 {
			q.Routines = append(q.Routines, plan)
		} else {
			q.Routines[i] = plan
		}
	default:
		return -1, "", false, errInvalid
	}
	return -1, "", true, nil
}

func (q *queue) applyTemplate(owner string, r TaskRequest) (int, string, bool, error) {
	i := slices.IndexFunc(q.Templates, func(v savedTemplate) bool { return v.Owner == owner && v.ID == r.ID })
	if r.ID != "" && (i < 0 || q.Templates[i].Version != r.Version) {
		return -1, "", false, errGone
	}
	if i < 0 && (r.Action != "template-save" || r.Version != "") {
		return -1, "", false, errInvalid
	}
	switch r.Action {
	case "template-open":
		return -1, q.Templates[i].Goal, false, nil
	case "template-delete":
		q.Templates = slices.Delete(q.Templates, i, i+1)
	case "template-save":
		title, goal := strings.TrimSpace(r.Title), strings.TrimSpace(r.Goal)
		if !(savedTask{Task: Task{Title: title}, Goal: goal}).validRequest(0) {
			return -1, "", false, errInvalid
		}
		v := savedTemplate{TaskTemplate: TaskTemplate{ID: r.ID, Title: title, Version: randomID()}, Owner: owner, Goal: goal}
		if i >= 0 {
			q.Templates[i] = v
		} else {
			count := 0
			for _, t := range q.Templates {
				if t.Owner == owner {
					count++
				}
			}
			if count >= maxTemplates || len(q.Templates) >= 4*maxTemplates {
				return -1, "", false, errLimit
			}
			v.ID = randomID()
			q.Templates = append(q.Templates, v)
		}
	default:
		return -1, "", false, errInvalid
	}
	return -1, "", true, nil
}

// Preview uses the worker's calendar implementation. It does not open the
// queue, invoke a provider, or start the service.
func (h *Host) PreviewSchedule(rev int, rule Schedule) ([]int64, error) {
	if err := h.lockRevision(rev); err != nil {
		return nil, err
	}
	h.mu.Unlock()
	now := time.Now().UnixMilli()
	out := make([]int64, 0, 3)
	for range 3 {
		next, err := rule.next(now, 0)
		if err != nil {
			return nil, err
		}
		out = append(out, next)
		now = next
	}
	return out, nil
}

type TaskIndex struct {
	Cursor       string   `json:"cursor"`
	Running      bool     `json:"running"`
	Shared       bool     `json:"shared"`
	Paused       bool     `json:"paused"`
	Items        []Task   `json:"items"`
	WorkspaceIDs []string `json:"workspaceIds"`
	Unread       int      `json:"unread"`
}

// A sidebar snapshot never starts a worker or fetches task answers.
func (h *Host) TaskIndex(rev int) (TaskIndex, error) {
	d, err := h.FollowTasks(context.Background(), rev, "")
	if err != nil {
		return TaskIndex{}, err
	}
	return TaskIndex{Cursor: d.Cursor, Items: d.Items, WorkspaceIDs: d.WorkspaceIDs, Unread: d.Unread,
		Paused: d.Paused, Running: d.Running, Shared: d.Shared}, nil
}

func (h *Host) UnreadTasks(rev int) (int, error) {
	index, err := h.TaskIndex(rev)
	return index.Unread, err
}
