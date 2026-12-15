package main

import (
	"strings"
	"testing"
)

func TestFormatTrayStatus(t *testing.T) {
	cases := []struct {
		name             string
		signedIn         bool
		activeRuns       int
		enabledSchedules int
		wantLabel        string
		wantTooltip      string
	}{
		{
			name:        "signed out",
			signedIn:    false,
			wantLabel:   "等待登录",
			wantTooltip: "等待登录",
		},
		{
			name:        "signed in idle",
			signedIn:    true,
			wantLabel:   "空闲",
			wantTooltip: "运行中",
		},
		{
			name:        "active runs only",
			signedIn:    true,
			activeRuns:  2,
			wantLabel:   "2 个任务进行中",
			wantTooltip: "2 个任务进行中",
		},
		{
			name:             "enabled schedules only",
			signedIn:         true,
			enabledSchedules: 3,
			wantLabel:        "3 个定时任务已启用",
			wantTooltip:      "3 个定时任务已启用",
		},
		{
			name:             "both active runs and schedules",
			signedIn:         true,
			activeRuns:       1,
			enabledSchedules: 2,
			wantLabel:        "1 个任务 · 2 个定时",
			wantTooltip:      "1 个任务进行中，2 个定时任务已启用",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			label, tooltip := formatTrayStatus(tc.signedIn, tc.activeRuns, tc.enabledSchedules)
			if !strings.Contains(label, tc.wantLabel) {
				t.Fatalf("label = %q, want substring %q", label, tc.wantLabel)
			}
			if !strings.Contains(tooltip, tc.wantTooltip) {
				t.Fatalf("tooltip = %q, want substring %q", tooltip, tc.wantTooltip)
			}
		})
	}
}

func TestTrayIconEmbedded(t *testing.T) {
	if len(trayIconPNG) < 8 || string(trayIconPNG[:4]) != "\x89PNG" {
		t.Fatalf("expected embedded PNG header, got %d bytes", len(trayIconPNG))
	}
}
