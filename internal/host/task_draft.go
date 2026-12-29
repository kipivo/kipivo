package host

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"time"

	"kipivo/internal/agent"
	"kipivo/internal/schedule"
)

type proposeTaskInput struct {
	agent.TaskDraft
	InMinutes int `json:"inMinutes"`
}

// A foreground tool can schedule a read-only one-shot task directly (bound to
// the originating chat, while-open, no worktree) or emit a live task-draft
// suggestion for recurring/external cases.
func (t *tools) proposeTask(raw string) string {
	if t.background || t.emit == nil || t.proposed || len(raw) > 32<<10 || !json.Valid([]byte(raw)) {
		return "invalid"
	}
	var in proposeTaskInput
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil {
		return "invalid"
	}
	v := in.TaskDraft
	v.Title, v.Goal = strings.TrimSpace(v.Title), strings.TrimSpace(v.Goal)
	if !(savedTask{Task: Task{Title: v.Title}, Goal: v.Goal}).validRequest(0) || len([]rune(v.Goal)) > 4000 {
		return "invalid"
	}
	var targetTime time.Time
	if in.InMinutes != 0 {
		if v.Kind != "once" || in.InMinutes < 1 || in.InMinutes > 7*1440 || v.At != "" || v.Date != "" {
			return "invalid"
		}
		targetTime = time.Now().Add(time.Duration(in.InMinutes) * time.Minute)
		v.Date = targetTime.Format(time.DateOnly)
		v.At = targetTime.Format("15:04")
	}
	rule := schedule.Rule{Kind: v.Kind, Zone: "UTC", Weekdays: v.Weekdays, MonthDay: v.MonthDay, Interval: v.Interval}
	if v.Kind == "interval" {
		if v.At != "" {
			return "invalid"
		}
	} else {
		at, err := time.Parse("15:04", v.At)
		if err != nil || len(v.At) != 5 {
			return "invalid"
		}
		rule.Minute = at.Hour()*60 + at.Minute()
	}
	if v.Kind == "once" {
		if v.Date != "today" && v.Date != "tomorrow" {
			if _, err := time.Parse(time.DateOnly, v.Date); err != nil {
				return "invalid"
			}
		}
		rule.Kind = "daily"
		if targetTime.IsZero() {
			if parsed, ok := resolveOnceLocalTime(v.Date, v.At, time.Now()); ok {
				targetTime = parsed
			}
		}
	} else if v.Date != "" {
		return "invalid"
	}
	if !rule.Valid() {
		return "invalid"
	}
	if v.Weekdays == nil {
		v.Weekdays = []int{}
	}
	// One-shot read-only tasks from an active built-in chat schedule directly
	// without extra confirmation and deliver their answer back to this chat.
	if v.Kind == "once" && !targetTime.IsZero() && t.canDirectSchedule() {
		if status := t.scheduleDirectOnce(v, targetTime); status != "" {
			return status
		}
	}
	t.proposed = true
	if t.emit(Event{Type: "task-draft", Draft: &v}) != nil {
		return "cancelled"
	}
	return "ok"
}

func (t *tools) canDirectSchedule() bool {
	return t.job.owner != "" &&
		t.job.chatID > 0 &&
		t.job.folder.valid() &&
		t.job.runtime.Profile != "" &&
		t.job.source != "" &&
		!externalSource(t.job.source)
}

func resolveOnceLocalTime(dateStr, atStr string, now time.Time) (time.Time, bool) {
	at, err := time.Parse("15:04", atStr)
	if err != nil {
		return time.Time{}, false
	}
	var day time.Time
	switch dateStr {
	case "today":
		day = now
	case "tomorrow":
		day = now.AddDate(0, 0, 1)
	default:
		d, err := time.ParseInLocation(time.DateOnly, dateStr, now.Location())
		if err != nil {
			return time.Time{}, false
		}
		day = d
	}
	return time.Date(day.Year(), day.Month(), day.Day(), at.Hour(), at.Minute(), 0, 0, now.Location()), true
}

func (t *tools) scheduleDirectOnce(v agent.TaskDraft, when time.Time) string {
	store, err := t.job.runtime.taskStore()
	if err != nil {
		return ""
	}
	profiles, err := t.job.runtime.publicModels()
	if err != nil {
		return ""
	}
	p, ok := modelProfiles(profiles).find(t.job.source)
	if !ok {
		return ""
	}
	now := time.Now().UnixMilli()
	start := max(when.UnixMilli(), now)
	task := savedTask{
		Task: Task{
			ID:           randomID(),
			Title:        v.Title,
			Project:      filepath.Base(t.job.folder.path),
			Model:        p.Name,
			Status:       taskQueued,
			Created:      now,
			Start:        start,
			Updated:      now,
			Zone:         when.Format("-07:00"),
			RunAfterQuit: false,
			ChatID:       t.job.chatID,
		},
		Owner:      t.job.owner,
		projectRef: t.job.folder.reference(),
		Provider:   p.ID,
		Goal:       v.Goal,
		WebSearch:  t.canSearchWeb(),
	}
	var wake bool
	if err := store.edit(func(q *queue) (bool, error) {
		if _, err := q.enqueue(t.job.owner, task); err != nil {
			return false, err
		}
		wake = q.needsWorker()
		return true, nil
	}); err != nil {
		return ""
	}
	_, _ = t.job.runtime.ensureService(store, wake)
	t.proposed = true
	return "scheduled"
}
