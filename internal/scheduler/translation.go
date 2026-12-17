package scheduler

import (
	"encoding/json/v2"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

// The model can propose civil timing and verbatim content only. Check every
// quoted span against the draft. Identity, delivery, permissions and budgets
// are supplied locally, never inferred from model-generated arguments.
type previewArguments struct {
	When            string `json:"when"`
	Kind            string `json:"kind"`
	Action          string `json:"action"`
	Text            string `json:"text"`
	Live            bool   `json:"live"`
	AfterSeconds    int64  `json:"afterSeconds"`
	At              string `json:"at"`
	IntervalSeconds int64  `json:"intervalSeconds"`
	Frequency       string `json:"frequency"`
	Clock           string `json:"clock"`
	Weekdays        []int  `json:"weekdays"`
	MonthDay        int    `json:"monthDay"`
	Count           int64  `json:"count"`
	Until           string `json:"until"`
	EndQuote        string `json:"endQuote"`
	Zone            string `json:"zone"`
	ZoneQuote       string `json:"zoneQuote"`
}

func translation(label string, raw []byte, draft, zone, provider, model string, ref time.Time) parsedIntent {
	unclear := parsedIntent{route: "clarify", issue: "translation_unclear"}
	switch label {
	case "chat", "web":
		return parsedIntent{route: "chat", needsWeb: label == "web"}
	case "manage":
		return parsedIntent{route: "manage"}
	case "unsupported":
		return parsedIntent{route: "unsupported", issue: "unsupported_action"}
	case "create":
	default:
		return unclear
	}
	return translateProposal(raw, draft, "", zone, provider, model, ref)
}

func translateProposal(raw []byte, draft, previous, zone, provider, model string, ref time.Time) parsedIntent {
	unclear := parsedIntent{route: "clarify", issue: "translation_unclear"}
	var v previewArguments
	quoted := func(span string) bool {
		return strings.TrimSpace(span) != "" && (strings.Contains(draft, span) || strings.Contains(previous, span))
	}
	evidence := func(present bool, span string) bool {
		if !present {
			return span == ""
		}
		return containsTiming(draft, span)
	}
	if len(raw) > 24<<10 || json.Unmarshal(raw, &v, json.RejectUnknownMembers(true)) != nil || !containsTiming(draft, v.When) ||
		!evidence(v.Count != 0 || v.Until != "", v.EndQuote) || !evidence(v.Zone != "", v.ZoneQuote) ||
		v.AfterSeconds < 0 || v.AfterSeconds > int64((1<<63-1)/time.Second) || v.AfterSeconds > 0 && (v.At != "" || v.Kind == Calendar) {
		return unclear
	}
	if v.Zone != "" {
		zone = v.Zone
	}
	loc, err := loadZone(zone)
	if err != nil {
		return parsedIntent{route: "clarify", issue: "invalid_timezone"}
	}
	f := ScheduleForm{Kind: v.Kind, Timezone: zone, At: v.At, IntervalSeconds: v.IntervalSeconds, Frequency: v.Frequency, Clock: v.Clock, Weekdays: v.Weekdays, MonthDay: v.MonthDay, Count: v.Count, Until: v.Until, MissedPolicy: storage.MissedRunOnce}
	delay := v.AfterSeconds
	if f.Kind == Interval && delay == 0 && f.At == "" {
		delay = f.IntervalSeconds
	}
	if delay > 0 && delay <= int64((1<<63-1)/time.Second) {
		f.At, f.Offset = localLabel(ceilSecond(ref).Add(time.Duration(delay)*time.Second), loc)
	}
	if v.Action != "clock" && !quoted(v.Text) || v.Action != "prompt" && v.Live {
		return unclear
	}
	switch v.Action {
	case "clock":
		if v.Text != "" {
			return unclear
		}
		f.Action, f.Name = storage.ActionClock, "本机报时"
	case "reminder":
		f.Action, f.Name, f.Text = storage.ActionReminder, "提醒", v.Text
	case "prompt":
		if prohibitedPrompt(v.Text) {
			return parsedIntent{route: "unsupported", issue: "unsupported_action"}
		}
		f.setPrompt(v.Text, provider, model, v.Live)
	default:
		return unclear
	}
	// Cross-check exact durations we can independently recognize. A partial
	// match inside a compound expression cannot establish its duration.
	when := normalized(v.When).text
	if !compoundDuration.MatchString(when) {
		if m := repeat.FindStringSubmatch(when); m != nil && (f.Kind != Interval || durationSeconds(m) != f.IntervalSeconds) {
			return unclear
		}
		if m := relativeMarker.FindString(when); m != "" && f.Kind == Once && durationSeconds(relative.FindStringSubmatch(m)) != delay {
			return unclear
		}
	}
	if m := countPattern.FindStringSubmatch(normalized(draft).text); m != nil && int64(valueOf(m[1])) != f.Count {
		return unclear
	}
	return parsedIntent{route: "review", form: f}
}
