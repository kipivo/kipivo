package host

import (
	"slices"
	"strings"
	"testing"
)

func TestParseTaskText(t *testing.T) {
	cases := []struct {
		question, kind, at, goal, date string
		days                           []int
		month, interval                int
	}{
		{"每个工作日上午 9 点，帮我整理昨天的工作内容，生成一份日报。", "weekdays", "09:00", "整理昨天的工作内容，生成一份日报。", "", nil, 0, 0},
		{"每周一至周五上午九点整理进度", "weekdays", "09:00", "整理进度", "", nil, 0, 0},
		{"周一到周五 09:30 汇总进展", "weekdays", "09:30", "汇总进展", "", nil, 0, 0},
		{"每周五下午三点半，汇总待办", "weekly", "15:30", "汇总待办", "", []int{5}, 0, 0},
		{"每周一上午九点分享总结", "weekly", "09:00", "分享总结", "", []int{1}, 0, 0},
		{"Every Monday at 9:15 am summarize meeting notes", "weekly", "09:15", "summarize meeting notes", "", []int{1}, 0, 0},
		{"每月31日 18:00，检查清单", "monthly", "18:00", "检查清单", "", nil, 31, 0},
		{"monthly on the 1st at 3 pm check tasks", "monthly", "15:00", "check tasks", "", nil, 1, 0},
		{"every 2 hours inspect files", "interval", "", "inspect files", "", nil, 0, 120},
		{"每隔5分钟，整理进度", "interval", "", "整理进度", "", nil, 0, 5},
		{"tomorrow at 12am report", "once", "00:00", "report", "tomorrow", nil, 0, 0},
		{"明天晚上8点看进展", "once", "20:00", "看进展", "tomorrow", nil, 0, 0},
		{"今天下午2点05分提醒我", "once", "14:05", "提醒我", "today", nil, 0, 0},
	}
	for _, tt := range cases {
		t.Run(tt.question, func(t *testing.T) {
			d := ParseTaskText(tt.question)
			if d.Kind != tt.kind || d.At != tt.at || d.Goal != tt.goal || d.Date != tt.date || d.MonthDay != tt.month || d.Interval != tt.interval || !slices.Equal(d.Weekdays, tt.days) || d.Title == "" {
				t.Fatalf("unexpected draft %+v", d)
			}
		})
	}
}

func TestParseTaskTextRejectsAmbiguity(t *testing.T) {
	for _, q := range []string{
		"Should we try every day at 9 am?", "每天9点开会？", "每天24:00，查询", "Every 1 minute report", "每隔4分钟刷新", "每周一到周五工作", "每天上午9点到下午3点整理资料",
		"every day at 1-5 pm do something", "每天18:65整理工作", "每天 12:301 转发", "明天晚上十八点开会", "daily at 14pm read", "每天九点", "Every Monday greet me", "每月32日 18:00 结算", "每天 10:00 " + strings.Repeat("x", 16001),
	} {
		if d := ParseTaskText(q); d.Kind != "" {
			t.Errorf("unexpected schedule for %.45s: %s", q, d.Kind)
		}
	}
}
