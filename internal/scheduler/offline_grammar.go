package scheduler

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The disconnected editor can still offer common local timers. This
// grammar is never used to decide whether to consult the intent model.
const number = `[0-9〇零一二两三四五六七八九十百千]+`
const durationText = `(半|` + number + `)\s*(个?小时|分钟|分|天|秒钟?|hours?|hrs?|minutes?|mins?|days?|seconds?|secs?)`
const dayText = `今天|明天|后天|大后天|今晚|明早|明晚|today|tomorrow|[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}|(?:` + number + `年)?` + number + `月` + number + `[日号]`
const dayPart = `凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|晚间`
const weekday = `[一二三四五六日天1-7]`

var (
	skipLanguage = regexp.MustCompile(`^(?:/|@|#?conv_|>|(?:请|帮我|请帮我)?(?:翻译|解释|改写|分析|举例|如何|怎么|为什么|模拟|假如|如果|不要创建|别创建)|(?:translate|explain|how to|what if)\b)`)
	negated      = regexp.MustCompile(`不要|别再|不需要|不用|无需|禁止|取消|暂停|停止|关闭|别提醒|don['’]t |do not |never |cancel |stop |pause `)
	manage       = regexp.MustCompile(`(?:把|将|修改|更改|取消|暂停|停止|恢复|删除).*(?:提醒|闹钟|周报|日报|晨报|定时|任务|改到|改为)|(?:取消|恢复|暂停)(?:上个|刚才|这个)|不要再提醒|别再提醒|(?:cancel|stop|pause|resume).*(?:reminder|schedule)`)
	explicit     = regexp.MustCompile(`提醒我|叫我|通知我|定时(?:发|查|提)|(?:设(?:置)?|定|建|创建)(?:个|一个|一下)?(?:闹钟|定时任务)|喊我|remind me|notify me|set (?:a |an )?(?:timer|alarm|reminder)`)
	requestVerb  = regexp.MustCompile(`帮我|给我|发(?:给)?我|send me|为我|告诉我|报时|查(?:询|一下)?|生成|汇报|总结|整理|发送|推送|播报|写|列出|输出|报告|带我|tell me|check |generate |report |write |show me`)
	relative     = regexp.MustCompile(`(?:再过|过|in\s+)?` + durationText + `\s*(?:以?后|之后|later)?`)
	repeat       = regexp.MustCompile(`(?:每隔?\s*|every\s+)` + durationText)
	daily        = regexp.MustCompile(`每(?:天|日)|daily|every day`)
	weekly       = regexp.MustCompile(`每(?:周|星期|礼拜)\s*(` + weekday + `(?:\s*(?:和|及|、|,|与)\s*(?:周|星期)?` + weekday + `)*)`)
	monthly      = regexp.MustCompile(`每月\s*(` + number + `)\s*[日号]`)
	datePattern  = regexp.MustCompile(`(?:` + dayText + `)`)
	numericDate  = regexp.MustCompile(`^(?:(` + number + `)[年-])?(` + number + `)[月-](` + number + `)[日号]?$`)
	clockPattern = regexp.MustCompile(`(?:at\s+)?(` + dayPart + `)?\s*(` + number + `)\s*(?::([0-9]{2})(?::([0-9]{2}))?|[点时](?:钟)?\s*(?:(半|一刻|三刻|` + number + `)\s*分?)?)(?:\s*(am|pm)\b)?`)
	countPattern = regexp.MustCompile(`[,，]?\s*(?:一共|共|总共|连续|for\s+)\s*(` + number + `)\s*(?:次|times?)`)
	endPattern   = regexp.MustCompile(`[,，]?\s*(?:截止到?|直到|截至|until\s+)\s*(` + dayText + `)`)
	reminder     = regexp.MustCompile(`^(?:(?:请|帮我|麻烦|给我|定时|记得|要|请你|please)\s*)*(?:提醒我|通知我|叫我|喊我|给我发(?:个|一条)?提醒|remind me(?: to)?|notify me)\s*[,，:：]?\s*`)
	clockRequest = regexp.MustCompile(`^(?:(?:请|帮我|麻烦|给我|告诉我|通知我|发给我|发我|发送|发|一下|下|报|播报|提醒我|此时|当前|现在|当时|到时|那时|的|本地|准确|具体|最新|当地|北京时间|查|是|时间是|几点|点|了|[ ,，:：])*(?:时间|几点(?:钟)?(?:了)?|报时)|(?:please )?(?:send me|tell me|show me) (?:the )?(?:current )?time)[。？?！! ]*$`)
)

// A zone mentioned inside the reminder is payload. Only consume a zone
// from the unquoted execution clause, using the original casing for IANA.
func (s *sentence) takeZone(clause string) string {
	if span := ianaZone.FindStringIndex(clause); span != nil {
		name := s.original[s.offsets[span[0]]:s.offsets[span[1]]]
		s.remove(span)
		return name
	}
	if span := endZone.FindStringIndex(clause); span != nil {
		s.remove(span)
		return map[string]string{"北京时间": "Asia/Shanghai", "上海时间": "Asia/Shanghai", "中国时间": "Asia/Shanghai", "纽约时间": "America/New_York", "东京时间": "Asia/Tokyo", "伦敦时间": "Europe/London"}[clause[span[0]:span[1]]]
	}
	return ""
}

func valueOf(raw string) int {
	if n, err := strconv.Atoi(raw); err == nil && n >= 0 && n <= 1_000_000 {
		return n
	}
	digits := map[rune]int{'〇': 0, '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}
	n, current, last := 0, -1, 10000
	for _, r := range raw {
		if d, ok := digits[r]; ok {
			if current > 0 && last != 10000 {
				return -1
			}
			current = max(0, current)*10 + d
			if current > 1_000_000 {
				return -1
			}
			continue
		}
		unit := map[rune]int{'十': 10, '百': 100, '千': 1000}[r]
		if unit == 0 || unit >= last || current > 9 || current == 0 {
			return -1
		}
		if current < 0 {
			if n != 0 || unit != 10 {
				return -1
			}
			current = 1
		}
		n += current * unit
		current, last = -1, unit
	}
	return n + max(current, 0)
}

func durationSeconds(m []string) int64 {
	unit := int64(1)
	switch m[2] {
	case "天", "day", "days":
		unit = 86400
	case "小时", "个小时", "hour", "hours", "hr", "hrs":
		unit = 3600
	case "分钟", "分", "minute", "minutes", "min", "mins":
		unit = 60
	}
	if m[1] == "半" {
		return unit / 2
	}
	return int64(valueOf(m[1])) * unit
}

func dateLabel(raw string, now time.Time) (time.Time, bool) {
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	switch raw {
	case "今天", "今晚", "today":
		return today, true
	case "明天", "明早", "明晚", "tomorrow":
		return today.AddDate(0, 0, 1), true
	case "后天":
		return today.AddDate(0, 0, 2), true
	case "大后天":
		return today.AddDate(0, 0, 3), true
	}
	m := numericDate.FindStringSubmatch(raw)
	if m == nil {
		return time.Time{}, false
	}
	year, month, day := now.Year(), valueOf(m[2]), valueOf(m[3])
	if m[1] != "" {
		year = valueOf(m[1])
	}
	if year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31 {
		return time.Time{}, false
	}
	date := time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
	return date, date.Day() == day
}

func clockLabel(m []string, day string) (string, bool) {
	h, minute, second := valueOf(m[2]), 0, 0
	if m[3] != "" {
		minute = valueOf(m[3])
	}
	if m[4] != "" {
		second = valueOf(m[4])
	}
	switch m[5] {
	case "半":
		minute = 30
	case "一刻":
		minute = 15
	case "三刻":
		minute = 45
	case "":
	default:
		minute = valueOf(m[5])
	}
	if h < 0 || h > 23 || minute < 0 || minute > 59 || second < 0 || second > 59 {
		return "", false
	}
	if m[6] != "" && m[1] != "" {
		return "", false
	}
	if m[6] == "pm" || day == "今晚" || day == "明晚" || strings.Contains("下午 晚上 傍晚 晚间", m[1]) && m[1] != "" {
		if h < 12 {
			h += 12
		}
	} else if m[1] == "中午" && h < 6 {
		h += 12
	} else if h == 12 && (m[1] == "凌晨" || m[6] == "am") {
		h = 0
	} else if m[1] == "" && m[3] == "" && m[6] == "" && day != "明早" && h > 0 && h < 12 {
		return "", false
	}
	return fmt.Sprintf("%02d:%02d:%02d", h, minute, second), true
}
