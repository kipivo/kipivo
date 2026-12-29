package host

import (
	"encoding/json"
	"strings"
	"time"

	"kipivo/internal/agent"
	"kipivo/internal/schedule"
)

type proposeTaskInput struct {
	agent.TaskDraft
	InMinutes int `json:"inMinutes"`
}

// A foreground tool can send at most one suggestion per turn. Deliberately keep
// storage, scheduling, permissions and native confirmation out of this path.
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
	if in.InMinutes != 0 {
		if v.Kind != "once" || in.InMinutes < 1 || in.InMinutes > 7*1440 || v.At != "" || v.Date != "" {
			return "invalid"
		}
		target := time.Now().Add(time.Duration(in.InMinutes) * time.Minute)
		v.Date = target.Format(time.DateOnly)
		v.At = target.Format("15:04")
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
	} else if v.Date != "" {
		return "invalid"
	}
	if !rule.Valid() {
		return "invalid"
	}
	if v.Weekdays == nil {
		v.Weekdays = []int{}
	}
	t.proposed = true
	if t.emit(Event{Type: "task-draft", Draft: &v}) != nil {
		return "cancelled"
	}
	return "ok"
}
