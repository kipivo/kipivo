package host

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"kipivo/internal/agent"
)

// Both terminal and desktop may propose a plan locally. Only recognize a
// leading, unambiguous time expression. Parsing never opens the task store.
var (
	repeatText   = regexp.MustCompile(`(?i)^(?:请你?|帮我)?(每个?工作日|每?周一(?:到|至)周五|每天|每日|每(?:周|星期)[日天一二三四五六]|每月\s*\d{1,2}\s*[号日]|今天|明天|every\s+(?:day|weekdays?|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b|daily\b|weekdays?\b|monthly\s+on\s+(?:the\s+)?\d{1,2}(?:st|nd|rd|th)?\b|today\b|tomorrow\b)`)
	timeText     = regexp.MustCompile(`(?i)^\s*(at\s+)?(早上|上午|中午|下午|傍晚|晚上|凌晨)?\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})(?:\s*[:：](\d{2})|\s*([点时])(半|\d{1,2}分?)?)?\s*(am|pm)?`)
	intervalText = regexp.MustCompile(`(?i)^(?:每隔?\s*(\d+)\s*(分钟|小时)|every\s+(\d+)\s+(minutes?|hours?)\b)`)
	dayNumber    = regexp.MustCompile(`\d+`)
)

func shortTitle(goal string) string {
	if index := strings.IndexAny(goal, "。！？\r\n"); index > 0 {
		goal = goal[:index]
	}
	runes := []rune(goal)
	return strings.TrimSpace(string(runes[:min(len(runes), 40)]))
}

func draftGoal(s string) string {
	s = strings.TrimLeftFunc(s, func(r rune) bool { return unicode.IsSpace(r) || strings.ContainsRune("，,、：:。-", r) })
	for _, prefix := range []string{"请你帮我", "请帮我", "你帮我", "帮我"} {
		if strings.HasPrefix(s, prefix) {
			return strings.TrimSpace(s[len(prefix):])
		}
	}
	return strings.TrimSpace(s)
}

func chineseHour(value string) int {
	if n, err := strconv.Atoi(value); err == nil {
		return n
	}
	switch value {
	case "十":
		return 10
	case "二十":
		return 20
	case "两":
		return 2
	}
	n := 0
	if strings.HasPrefix(value, "二十") {
		n = 20
		value = value[len("二十"):]
	} else if strings.HasPrefix(value, "十") {
		n = 10
		value = value[len("十"):]
	}
	if utf8.RuneCountInString(value) != 1 {
		return -1
	}
	for i, r := range []rune("一二三四五六七八九") {
		if value == string(r) {
			return n + i + 1
		}
	}
	return -1
}

func draftTime(s string) (string, string) {
	m := timeText.FindStringSubmatch(s)
	if m == nil || (m[1] == "" && m[4] == "" && m[5] == "" && m[7] == "") {
		return "", ""
	}
	rest := s[len(m[0]):]
	if rest != "" {
		r, _ := utf8.DecodeRuneInString(rest)
		// Don't interpret a partial timestamp or a time range as a goal.
		if strings.ContainsRune("点时:：~～至到-–—", r) || unicode.IsDigit(r) || unicode.IsLetter(r) && !unicode.Is(unicode.Han, r) && !strings.HasSuffix(m[0], " ") {
			return "", ""
		}
	}
	hour := chineseHour(m[3])
	period := strings.ToLower(m[2] + m[7])
	if hour < 0 || hour > 23 || m[2] != "" && m[7] != "" || m[7] != "" && (hour > 12 || hour < 1) || m[2] != "" && hour > 12 {
		return "", ""
	}
	minute, _ := strconv.Atoi(strings.TrimSuffix(m[4]+m[6], "分"))
	if m[6] == "半" {
		minute = 30
	}
	if minute >= 60 {
		return "", ""
	}
	switch period {
	case "下午", "晚上", "傍晚", "pm":
		if hour < 12 {
			hour += 12
		}
	case "中午":
		if hour > 0 && hour < 5 {
			hour += 12
		}
	case "凌晨", "上午", "早上", "am":
		if hour == 12 {
			hour = 0
		}
	}
	return fmt.Sprintf("%02d:%02d", hour, minute), draftGoal(rest)
}

// ParseTaskText returns an empty kind for ordinary chat or incomplete input.
func ParseTaskText(text string) agent.TaskDraft {
	text = strings.TrimSpace(text)
	if !utf8.ValidString(text) || strings.ContainsRune(text, 0) || utf8.RuneCountInString(text) > maxPrompt || strings.HasSuffix(text, "?") || strings.HasSuffix(text, "？") {
		return agent.TaskDraft{}
	}
	d := agent.TaskDraft{Weekdays: []int{}}
	if m := intervalText.FindStringSubmatch(text); m != nil {
		n, err := strconv.Atoi(m[1] + m[3])
		if err != nil || n < 1 || n > 10080 {
			return agent.TaskDraft{}
		}
		if m[2] == "小时" || strings.HasPrefix(strings.ToLower(m[4]), "hour") {
			n *= 60
		}
		if n < 5 || n > 10080 {
			return agent.TaskDraft{}
		}
		d.Kind, d.Interval, d.Goal = "interval", n, draftGoal(text[len(m[0]):])
	} else {
		head := repeatText.FindString(text)
		if head == "" {
			return agent.TaskDraft{}
		}
		d.At, d.Goal = draftTime(text[len(head):])
		if d.At == "" {
			return agent.TaskDraft{}
		}
		day := strings.ToLower(head)
		switch {
		case strings.HasSuffix(day, "今天") || day == "today":
			d.Kind, d.Date = "once", "today"
		case strings.HasSuffix(day, "明天") || day == "tomorrow":
			d.Kind, d.Date = "once", "tomorrow"
		case strings.Contains(day, "weekday") || strings.Contains(day, "工作日") || strings.Contains(day, "周一到周五") || strings.Contains(day, "周一至周五"):
			d.Kind = "weekdays"
		case strings.Contains(day, "每月") || strings.HasPrefix(day, "monthly"):
			d.Kind = "monthly"
			d.MonthDay, _ = strconv.Atoi(dayNumber.FindString(day))
			if d.MonthDay < 1 || d.MonthDay > 31 {
				return agent.TaskDraft{}
			}
		case strings.HasSuffix(day, "每天") || strings.HasSuffix(day, "每日") || day == "daily" || strings.HasSuffix(day, " day"):
			d.Kind = "daily"
		default:
			for i, label := range []string{"sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"} {
				if strings.HasSuffix(day, label) || strings.HasSuffix(day, string([]rune("日一二三四五六")[i])) || i == 0 && strings.HasSuffix(day, "天") {
					d.Kind, d.Weekdays = "weekly", []int{i}
					break
				}
			}
		}
	}
	d.Title = shortTitle(d.Goal)
	if d.Kind == "" || d.Title == "" {
		return agent.TaskDraft{}
	}
	return d
}
