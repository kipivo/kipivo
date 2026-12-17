package scheduler

import (
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/storage"
)

// ScheduleForm carries local civil labels, never a client-computed deadline.
// An explicit offset disambiguates repeated hours. Only Go resolves instants.
type ScheduleForm struct {
	Unknown         map[string]json.RawMessage `json:",embed"`
	Name            string                     `json:"name"`
	Action          string                     `json:"action"`
	Text            string                     `json:"text"`
	Timezone        string                     `json:"timezone"`
	Kind            string                     `json:"kind"`
	At              string                     `json:"at,omitempty"`
	Offset          string                     `json:"offset,omitempty"`
	IntervalSeconds int64                      `json:"intervalSeconds,omitempty"`
	Frequency       string                     `json:"frequency,omitempty"`
	Weekdays        []int                      `json:"weekdays,omitempty"`
	MonthDay        int                        `json:"monthDay,omitempty"`
	Clock           string                     `json:"clock,omitempty"`
	Count           int64                      `json:"count,omitempty"`
	Until           string                     `json:"until,omitempty"`
	UntilOffset     string                     `json:"untilOffset,omitempty"`
	MissedPolicy    storage.MissedRunPolicy    `json:"missedPolicy"`
	ProviderID      string                     `json:"providerId,omitempty"`
	ModelID         string                     `json:"modelId,omitempty"`
	TokenLimit      int                        `json:"tokenLimit,omitempty"`
	RequireSearch   bool                       `json:"requireSearch,omitempty"`
}

const civilLayout = "2006-01-02T15:04:05"
const maxScheduleText = 16384

func localLabel(t time.Time, loc *time.Location) (string, string) {
	v := t.In(loc)
	return v.Format(civilLayout), v.Format("-07:00")
}

func parseLabel(raw, offset string, loc *time.Location) (int64, []string, error) {
	if len(raw) == len("2006-01-02T15:04") {
		raw += ":00"
	}
	label, err := time.Parse(civilLayout, raw)
	if err != nil || label.Format(civilLayout) != raw {
		return 0, nil, invalid("invalid_time")
	}
	choices := wallInstants(label, loc)
	if len(choices) == 0 {
		return 0, nil, invalid("missing_hour")
	}
	offsets := make([]string, 0, len(choices))
	for _, t := range choices {
		_, zone := localLabel(t, loc)
		if zone == offset || len(choices) == 1 && offset == "" {
			return t.UnixMilli(), nil, nil
		}
		offsets = append(offsets, zone)
	}
	return 0, offsets, invalid("choose_offset")
}

func formFor(s storage.Schedule) (ScheduleForm, error) {
	loc, err := loadZone(s.Timezone)
	if err != nil {
		return ScheduleForm{}, err
	}
	r := s.Rule
	f := ScheduleForm{Name: s.Name, Action: s.Action, Text: s.Prompt, Timezone: s.Timezone, Kind: r.Kind, IntervalSeconds: r.IntervalSeconds,
		Frequency: r.Frequency, Weekdays: r.Weekdays, MonthDay: r.MonthDay, Clock: r.Clock, Count: r.Count, MissedPolicy: s.MissedPolicy, ProviderID: s.ProviderID, ModelID: s.ModelID, TokenLimit: s.TokenLimit, RequireSearch: s.RequireSearch}
	if r.FirstMS != 0 {
		f.At, f.Offset = localLabel(time.UnixMilli(r.FirstMS), loc)
	}
	if r.UntilMS != 0 {
		f.Until, f.UntilOffset = localLabel(time.UnixMilli(r.UntilMS), loc)
	}
	return f, nil
}

// Older reviewed prompts may predate a live-data check. Require a new
// review before any network access can be added to an existing schedule.
func needsSearchReview(s storage.Schedule) bool {
	return s.Action == storage.ActionPrompt && !s.RequireSearch && requiresSearch(s.Prompt)
}

func (f ScheduleForm) definition(now time.Time) (storage.Schedule, []string, error) {
	var s storage.Schedule
	if len(f.Unknown) != 0 || len(f.Text) > maxScheduleText || !utf8.ValidString(f.Text) || len(f.Name) > 256 || len(f.Timezone) > 100 || strings.ContainsRune(f.Text, 0) ||
		f.MissedPolicy != storage.MissedSkip && f.MissedPolicy != storage.MissedRunOnce {
		return s, nil, invalid("invalid_input")
	}
	loc, err := loadZone(f.Timezone)
	if err != nil {
		return s, nil, err
	}
	s.Name = strings.TrimSpace(f.Name)
	if s.Name == "" {
		return s, nil, invalid("missing_name")
	}
	s.Action, s.Prompt, s.MissedPolicy, s.Timezone = f.Action, f.Text, f.MissedPolicy, f.Timezone
	if f.Action != storage.ActionClock && strings.TrimSpace(f.Text) == "" {
		return s, nil, invalid("missing_action")
	}
	if f.Action != storage.ActionPrompt && (f.ProviderID != "" || f.ModelID != "" || f.RequireSearch || f.TokenLimit != 0) {
		return s, nil, invalid("invalid_action")
	}
	switch f.Action {
	case storage.ActionClock:
		if f.Text != "" {
			return s, nil, invalid("invalid_action")
		}
	case storage.ActionReminder:
	case storage.ActionPrompt:
		s.ProviderID, s.ModelID = strings.TrimSpace(f.ProviderID), strings.TrimSpace(f.ModelID)
		if s.ProviderID == "" || s.ModelID == "" || len(s.ProviderID) > 256 || len(s.ModelID) > 256 {
			return s, nil, invalid("model_required")
		}
		if f.TokenLimit < 0 || f.TokenLimit > 100_000_000 {
			return s, nil, invalid("invalid_budget")
		}
		if prohibitedPrompt(f.Text) {
			return s, nil, invalid("unsupported_action")
		}
		s.TokenLimit, s.RequireSearch = f.TokenLimit, f.RequireSearch
		if needsSearchReview(s) {
			return s, nil, invalid("search_required")
		}
	default:
		return s, nil, invalid("invalid_action")
	}
	s.Rule = storage.ScheduleRule{Kind: f.Kind, IntervalSeconds: f.IntervalSeconds, Frequency: f.Frequency, Weekdays: append([]int(nil), f.Weekdays...), MonthDay: f.MonthDay, Clock: f.Clock, Count: f.Count}
	var offsets []string
	if f.At != "" || f.Offset != "" || f.Kind != Calendar {
		s.Rule.FirstMS, offsets, err = parseLabel(f.At, f.Offset, loc)
		if err != nil {
			return s, offsets, err
		}
		if s.Rule.FirstMS <= now.UnixMilli() {
			return s, nil, invalid("time_passed")
		}
	}
	if f.Until != "" || f.UntilOffset != "" {
		s.Rule.UntilMS, offsets, err = parseLabel(f.Until, f.UntilOffset, loc)
		if err != nil {
			if len(offsets) > 0 {
				return s, offsets, invalid("choose_until_offset")
			}
			return s, nil, err
		}
	}
	timer, err := compile(s)
	if err != nil {
		return s, nil, err
	}
	s.NextRunAt, err = timer.next(now, 0)
	if err != nil {
		return s, nil, err
	}
	if s.NextRunAt.IsZero() {
		return s, nil, invalid("invalid_end")
	}
	s.Enabled, s.State = true, storage.ScheduleActive
	return s, nil, nil
}
