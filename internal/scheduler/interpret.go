package scheduler

import (
	"regexp"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

type parsedIntent struct {
	needsWeb     bool
	route, issue string
	form         ScheduleForm
}

func (f *ScheduleForm) setPrompt(text, provider, model string, live bool) {
	f.Action, f.Name, f.Text = storage.ActionPrompt, "定时生成", text
	f.ProviderID, f.ModelID = provider, model
	f.MissedPolicy = storage.MissedSkip
	f.RequireSearch = live || requiresSearch(text)
	if f.RequireSearch {
		f.Name = "定时查询"
	}
}

var (
	multiple       = regexp.MustCompile(`(?:然后|另外|同时|并且|以及|再帮我|再提醒我|再给我|并提醒我|再发我)|(?:提醒我.*提醒我)`)
	recurring      = regexp.MustCompile(`每(?:隔|天|日|周|月|星期|工作日|礼拜|年)|\bevery |\bdaily\b`)
	relativeMarker = regexp.MustCompile(`(?:再过|过|in\s+)` + durationText + `|` + durationText + `\s*(?:以后|之后|后|later)`)
	// A match inside a compound duration is not an independent time. Leave
	// these for manual review when the model is unavailable.
	compoundDuration = regexp.MustCompile(`(?:` + number + `\s*个?\s*半|` + number + `[.点]` + number + `)\s*(?:个?小时|分钟|分|天|秒|hours?|minutes?|days?|seconds?)|` + durationText + `\s*(?:又|和|and)?\s*` + durationText)
	endZone          = regexp.MustCompile(`北京时间|上海时间|中国时间|纽约时间|东京时间|伦敦时间`)
	vagueZone        = regexp.MustCompile(`(?i)\b(?:cst|est|pst|edt|pdt|gmt|utc[+-][0-9]+)\b`)
)

func firstTiming(text string) int {
	first := len(text)
	for _, re := range []*regexp.Regexp{relativeMarker, recurring, clockPattern, repeat} {
		if span := re.FindStringIndex(text); span != nil {
			first = min(first, span[0])
		}
	}
	return first
}

// interpret is deliberately local. An unknown scheduling request can be
// completed in the editor without exposing the draft to a provider.
func interpret(raw, zone, provider, model string, ref time.Time) parsedIntent {
	draft := strings.TrimSpace(raw)
	if len(draft) > maxScheduleText {
		if explicit.MatchString(draft) || recurring.MatchString(draft) {
			return parsedIntent{route: "unsupported", issue: "too_long"}
		}
		return parsedIntent{route: "chat"}
	}
	src := normalized(draft)
	text := src.text
	if skipLanguage.MatchString(text) || draft == "" {
		return parsedIntent{route: "chat"}
	}
	if manage.MatchString(text) && !strings.Contains(text, "提醒我取消") {
		return parsedIntent{route: "manage"}
	}
	intent := explicit.FindStringIndex(text)
	if strings.HasPrefix(text, "不要") || strings.HasPrefix(text, "不用") || strings.HasPrefix(text, "别") || strings.HasPrefix(text, "请不要") {
		return parsedIntent{route: "chat"}
	}
	// A time inside an ordinary query describes its subject. Require an
	// instruction after the timing clause unless scheduling is explicit.
	first := firstTiming(text)
	verb := requestVerb.FindStringIndex(text[first:])
	if intent == nil && verb == nil && !external.MatchString(text[first:]) {
		return parsedIntent{route: "chat", needsWeb: !negated.MatchString(text) && requiresSearch(text)}
	}
	// A negative instruction in the payload can constrain the task. Only
	// negation before the request itself cancels scheduling.
	if no := negated.FindStringIndex(text); no != nil && (intent == nil || no[0] < intent[0]) &&
		(verb == nil || no[0] < first+verb[0]) {
		return parsedIntent{route: "chat"}
	}
	f := ScheduleForm{Name: "提醒", Action: storage.ActionReminder, Kind: Once, Timezone: zone, MissedPolicy: storage.MissedRunOnce}
	clarify := func(key string) parsedIntent { return parsedIntent{route: "clarify", form: f, issue: key} }
	if multiple.MatchString(text) {
		return parsedIntent{route: "unsupported", issue: "multiple_actions"}
	}
	clause := text
	if intent != nil && first < intent[0] {
		clause = text[:intent[0]]
	}
	if (relativeMarker.MatchString(clause) || repeat.MatchString(clause)) && compoundDuration.MatchString(clause) {
		f.Text = draft
		return clarify("ambiguous_time")
	}
	if vagueZone.MatchString(clause) {
		f.Timezone = ""
		return clarify("invalid_timezone")
	}
	if name := src.takeZone(clause); name != "" {
		f.Timezone = name
	}
	loc, err := loadZone(f.Timezone)
	if err != nil {
		return clarify("invalid_timezone")
	}
	now := ref.In(loc)
	if m := src.take(countPattern); m != nil {
		f.Count = int64(valueOf(m[1]))
		if f.Count <= 0 {
			return clarify("invalid_end")
		}
	}
	if m := src.take(endPattern); m != nil {
		end, ok := dateLabel(m[1], now)
		if !ok || f.Count > 0 {
			return clarify("invalid_end")
		}
		f.Until = end.Format("2006-01-02") + "T23:59:59"
	}
	issue := ""
	switch {
	case repeat.MatchString(src.text):
		f.Kind = Interval
		f.IntervalSeconds = durationSeconds(src.take(repeat))
		if f.IntervalSeconds < 60 || f.IntervalSeconds > int64((1<<63-1)/time.Second) {
			issue = "invalid_interval"
		} else {
			f.At, f.Offset = localLabel(ceilSecond(now).Add(time.Duration(f.IntervalSeconds)*time.Second), loc)
		}
	case daily.MatchString(src.text):
		src.take(daily)
		f.Kind, f.Frequency = Calendar, "daily"
	case weekly.MatchString(src.text):
		m := src.take(weekly)
		f.Kind, f.Frequency = Calendar, "weekly"
		for _, d := range m[1] {
			if d == '日' || d == '天' {
				f.Weekdays = append(f.Weekdays, 0)
			} else if n := valueOf(string(d)); n >= 1 && n <= 7 {
				f.Weekdays = append(f.Weekdays, n%7)
			}
		}
	case monthly.MatchString(src.text):
		f.Kind, f.Frequency = Calendar, "monthly"
		f.MonthDay = valueOf(src.take(monthly)[1])
	case recurring.MatchString(src.text):
		return clarify("invalid_rule")
	case relativeMarker.MatchString(src.text):
		m := src.take(relativeMarker)
		d := durationSeconds(relative.FindStringSubmatch(m[0]))
		if d <= 0 || d > int64((1<<63-1)/time.Second) || strings.Contains(text, "提前") || strings.Contains(text, "-") && strings.HasPrefix(text, "-") {
			issue = "invalid_time"
		} else {
			f.At, f.Offset = localLabel(ceilSecond(now).Add(time.Duration(d)*time.Second), loc)
		}
	}
	if f.Kind == Calendar || f.At == "" && issue == "" {
		day := ""
		if f.Kind != Calendar {
			if m := src.take(datePattern); m != nil {
				day = m[0]
			}
		}
		clock := src.take(clockPattern)
		if clock == nil {
			issue = "missing_time"
		} else if hms, ok := clockLabel(clock, day); !ok {
			issue = "ambiguous_time"
		} else if f.Kind == Calendar {
			if !strings.HasSuffix(hms, ":00") {
				issue = "invalid_time"
			} else {
				f.Clock = hms[:5]
			}
		} else {
			if day == "" {
				day = "今天"
			}
			date, ok := dateLabel(day, now)
			if !ok {
				issue = "invalid_time"
			} else {
				f.At = date.Format("2006-01-02") + "T" + hms
			}
		}
	}
	if relativeMarker.MatchString(src.text) || recurring.MatchString(src.text) || clockPattern.MatchString(src.text) || strings.Contains(text, "提前") || strings.Contains(src.text, "下周") {
		f.At, f.Offset, f.Clock = "", "", ""
		issue = "ambiguous_time"
	}
	body := src.body()
	cmd := normalized(body)
	if prefix := reminder.FindStringIndex(cmd.text); prefix != nil {
		f.Text = strings.TrimSpace(body[cmd.offsets[prefix[1]]:])
	} else if clockRequest.MatchString(cmd.text) {
		f.Action, f.Name = storage.ActionClock, "本机报时"
	} else if body != "" {
		if prohibitedPrompt(body) {
			return parsedIntent{route: "unsupported", issue: "unsupported_action"}
		}
		f.setPrompt(body, provider, model, false)
	}
	if f.Action != storage.ActionClock && f.Text == "" && issue == "" {
		issue = "missing_action"
	}
	if issue != "" {
		return clarify(issue)
	}
	return parsedIntent{route: "review", form: f}
}

func ceilSecond(t time.Time) time.Time {
	if t.Nanosecond() == 0 {
		return t
	}
	return t.Truncate(time.Second).Add(time.Second)
}
