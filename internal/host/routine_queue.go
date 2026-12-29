package host

import (
	"slices"
	"strings"
	"time"

	"kipivo/internal/schedule"
)

const (
	maxRoutines       = 16
	maxTemplates      = 32
	maxRunsPerRoutine = 12
	maxOwnerRuns      = 48
	maxRuns           = 128
)

// Only the public summary crosses the bridge. Goals are loaded on explicit
// selection, and directory identities never leave the host.
type Routine struct {
	ID           string   `json:"id"`
	Version      string   `json:"version"`
	Title        string   `json:"title"`
	Project      string   `json:"project"`
	Provider     string   `json:"provider"`
	Model        string   `json:"model"`
	Schedule     Schedule `json:"schedule"`
	Next         int64    `json:"next"`
	Paused       bool     `json:"paused"`
	Error        string   `json:"error"`
	Skipped      int64    `json:"skipped,omitempty"`
	RunAfterQuit bool     `json:"runAfterQuit,omitempty"`
}

type savedRoutine struct {
	Routine
	projectRef
	Owner, Goal string
}

type TaskTemplate struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	Title   string `json:"title"`
}

type savedTemplate struct {
	TaskTemplate
	Owner, Goal string
}

func (q *queue) validLibrary() bool {
	for _, r := range q.Routines {
		if !taskID.MatchString(r.ID) || !taskID.MatchString(r.Version) || !schedule.Rule(r.Schedule).Valid() ||
			r.Owner == "" || r.Provider == "" || r.Key == "" || r.Goal == "" || !r.Paused && r.Next <= 0 {
			return false
		}
	}
	for _, v := range q.Templates {
		if !taskID.MatchString(v.ID) || !taskID.MatchString(v.Version) || v.Owner == "" || v.Goal == "" {
			return false
		}
	}
	return true
}

func (q *queue) routine(owner, id string) int {
	return slices.IndexFunc(q.Routines, func(r savedRoutine) bool { return r.Owner == owner && r.ID == id })
}

func (q *queue) hasRun(owner, id string) bool {
	return slices.ContainsFunc(q.Items, func(t savedTask) bool { return t.Owner == owner && t.RoutineID == id && t.pending() })
}

func (q *queue) nextRoutine(open activeWindows) *savedRoutine {
	var next *savedRoutine
	for i := range q.Routines {
		r := &q.Routines[i]
		if !r.Paused && (r.RunAfterQuit || open[r.Owner]) && (next == nil || r.Next < next.Next) {
			next = r
		}
	}
	return next
}

func (r *savedRoutine) pause(code string) {
	r.Paused = true
	r.Error = code
	r.Next = 0
	r.Version = randomID()
}

func (r *savedRoutine) advance(now int64) bool {
	next, err := r.Schedule.next(now, r.Next)
	if err != nil {
		r.pause(errInvalid.Error())
		return false
	}
	r.Next = next
	return true
}

// Dispatch and claim are part of the same durable transaction. Claim only
// the oldest due slot, coalescing downtime without ever replaying a run.
func (q *queue) dispatchRoutine(now int64, open activeWindows) bool {
	r := q.nextRoutine(open)
	if q.Paused || r == nil || r.Next > now {
		return false
	}
	if earlier := q.earliest(open); earlier != nil && earlier.due() <= r.Next {
		return false
	}
	due := r.Next
	if !r.advance(now) {
		return true
	}
	if (r.Schedule.SkipMissed && now-due >= 60_000) || q.hasRun(r.Owner, r.ID) {
		r.Skipped = due
		return true
	}
	if _, err := q.addRun(*r, due, now); err != nil {
		r.pause(err.Error())
	}
	return true
}

func (q *queue) addRun(r savedRoutine, due, now int64) (int, error) {
	if q.hasRun(r.Owner, r.ID) {
		return -1, errTask
	}
	index, err := q.retireRun(r)
	if err != nil {
		return -1, err
	}
	run := savedTask{
		Task:       Task{ID: randomID(), Title: r.Title, RoutineID: r.ID, RunAfterQuit: r.RunAfterQuit, Project: r.Project, Model: r.Model, Zone: r.Schedule.Zone, Start: due, Created: now, Updated: now, Status: taskQueued},
		projectRef: r.projectRef, Owner: r.Owner, Provider: r.Provider, Goal: r.Goal,
	}
	zone, ok := schedule.Rule(r.Schedule).Location()
	if !ok {
		return -1, errInvalid
	}
	if err := run.expandGoal(zone); err != nil {
		return -1, err
	}
	if index >= 0 {
		q.retired = append(q.retired, q.Items[index].ID)
		q.Items = slices.Delete(q.Items, index, index+1)
	}
	q.Items = append(q.Items, run)
	return len(q.Items) - 1, nil
}

// Bound history separately from one-off jobs. Never remove another account's
// records to make room for a manual run, or touch active or attached tasks.
func (q *queue) retireRun(r savedRoutine) (int, error) {
	total, owned, same := 0, 0, 0
	first, match := -1, -1
	for i, t := range q.Items {
		if t.RoutineID == "" {
			continue
		}
		total++
		if t.Owner != r.Owner {
			continue
		}
		owned++
		if first < 0 && t.deletable() {
			first = i
		}
		if t.RoutineID == r.ID {
			same++
			if match < 0 && t.deletable() {
				match = i
			}
		}
	}
	if same >= maxRunsPerRoutine {
		first = match
	} else if total < maxRuns && owned < maxOwnerRuns {
		return -1, nil
	}
	if first < 0 {
		return -1, errLimit
	}
	return first, nil
}

func (q *queue) completeRun(t savedTask, now int64) {
	if t.RoutineID == "" {
		return
	}
	i := q.routine(t.Owner, t.RoutineID)
	if i < 0 {
		return
	}
	r := &q.Routines[i]
	if r.Paused {
		return
	}
	if t.Error == errConfig.Error() || t.Error == errProject.Error() {
		r.pause(t.Error)
	} else if r.Next <= now {
		// Do not immediately rerun a schedule that took longer than its period.
		r.Skipped = r.Next
		r.advance(now)
	}
}

// ExpandTaskGoal is shared by offline previews and the exact approved request.
// Only literal substitutions are supported, with no shell or file interpolation.
func ExpandTaskGoal(goal, project string, at time.Time) string {
	return strings.NewReplacer("{{date}}", at.Format(time.DateOnly), "{{project}}", project).Replace(goal)
}

func (t *savedTask) expandGoal(zone *time.Location) error {
	if !strings.Contains(t.Goal, "{{") {
		return nil
	}
	at := max(t.Start, t.Created)
	if t.RoutineID == "" && t.Start > 0 {
		at = t.Start
	}
	t.Goal = ExpandTaskGoal(t.Goal, t.Project, time.UnixMilli(at).In(zone))
	if !t.validRequest(0) {
		return errLimit
	}
	return nil
}
