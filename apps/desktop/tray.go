package main

import (
	"context"
	_ "embed"
	"fmt"
	"log"
	"time"

	"github.com/egoist/mygo"
)

//go:embed resources/tray.png
var trayIconPNG []byte

var OpenAtLoginEvent = mygo.NewEvent[bool]("desktop:open-at-login")

const trayRefreshInterval = 5 * time.Second

func formatTrayStatus(signedIn bool, activeRuns, enabledSchedules int) (label, tooltip string) {
	if !signedIn {
		return "状态：等待登录", "Kipivo · 等待登录"
	}
	switch {
	case activeRuns > 0 && enabledSchedules > 0:
		return fmt.Sprintf("状态：进行中（%d 个任务 · %d 个定时）", activeRuns, enabledSchedules),
			fmt.Sprintf("Kipivo · %d 个任务进行中，%d 个定时任务已启用", activeRuns, enabledSchedules)
	case activeRuns > 0:
		return fmt.Sprintf("状态：%d 个任务进行中", activeRuns),
			fmt.Sprintf("Kipivo · %d 个任务进行中", activeRuns)
	case enabledSchedules > 0:
		return fmt.Sprintf("状态：待机（%d 个定时任务已启用）", enabledSchedules),
			fmt.Sprintf("Kipivo · %d 个定时任务已启用", enabledSchedules)
	default:
		return "状态：空闲", "Kipivo · 运行中"
	}
}

func (a *desktopApp) setupTray(ctx context.Context) {
	statusItem := &mygo.MenuItem{
		ID:       "status",
		Label:    "状态：等待登录",
		Disabled: true,
	}
	loginChecked := a.openAtLogin != nil && a.openAtLogin()
	openAtLoginItem := &mygo.MenuItem{
		ID:       "open_at_login",
		Type:     mygo.MenuItemCheckbox,
		Label:    "登录时自动启动",
		Disabled: a.setOpenAtLogin == nil,
		Checked:  loginChecked,
		Click: func(item *mygo.MenuItem, _ *mygo.Window) {
			if a.setOpenAtLogin == nil || a.openAtLogin == nil {
				item.SetChecked(false)
				return
			}
			if err := a.setOpenAtLogin(item.IsChecked()); err != nil {
				log.Printf("set open-at-login failed: %v", err)
			}
			actual := a.openAtLogin()
			item.SetChecked(actual)
			_ = OpenAtLoginEvent.Broadcast(actual)
		},
	}
	inbox := &mygo.MenuItem{ID: "inbox", Label: "任务中心", Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
		a.workspace.schedules.selectOccurrence("inbox")
		a.openMainWindow()
	}}
	menu := mygo.NewMenu([]*mygo.MenuItem{
		statusItem,
		mygo.Separator(),
		{
			ID:    "open",
			Label: "打开 Kipivo",
			Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
				a.openMainWindow()
			},
		},
		inbox, openAtLoginItem,
		mygo.Separator(),
		{
			ID:    "quit",
			Label: "退出 Kipivo",
			Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
				mygo.App.Quit()
			},
		},
	})

	tray, err := mygo.NewTray(mygo.TrayOptions{
		ID:      "com.kipivo.desktop.tray",
		Icon:    trayIconPNG,
		ToolTip: "Kipivo",
		Menu:    menu,
	})
	if err != nil {
		log.Printf("tray unavailable: %v", err)
		return
	}

	a.trayMu.Lock()
	a.tray = tray
	a.trayMu.Unlock()

	var (
		lastLabel   string
		lastTooltip string
	)
	refresh := func() {
		work, err := a.account.activeWorkSummary()
		label, tooltip := formatTrayStatus(work.signedIn, work.activeRuns, work.enabledSchedules)
		if work.unread > 0 {
			label += fmt.Sprintf(" · %d 未读", work.unread)
			tooltip += fmt.Sprintf(" · %d 未读", work.unread)
		}
		if err != nil {
			label, tooltip = "状态：暂时无法获取", "Kipivo · 暂时无法获取任务状态"
		}
		if label != lastLabel || tooltip != lastTooltip {
			lastLabel, lastTooltip = label, tooltip
			statusItem.SetLabel(label)
			tray.SetToolTip(tooltip)
		}
		if a.openAtLogin != nil {
			currentLogin := a.openAtLogin()
			if currentLogin != openAtLoginItem.IsChecked() {
				openAtLoginItem.SetChecked(currentLogin)
				_ = OpenAtLoginEvent.Broadcast(currentLogin)
			}
		}
	}
	refresh()

	go func() {
		ticker := time.NewTicker(trayRefreshInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				refresh()
			}
		}
	}()
}

func (a *desktopApp) destroyTray() {
	a.trayMu.Lock()
	tray := a.tray
	a.tray = nil
	a.trayMu.Unlock()
	if tray != nil {
		tray.Destroy()
	}
}
