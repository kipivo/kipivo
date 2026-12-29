package main

import (
	"context"
	"fmt"
	"sync"

	"kipivo/internal/desktop"
	"kipivo/internal/i18n"
	"kipivo/internal/nativeui"
	"kipivo/internal/window"
)

type trayController struct {
	app     window.App
	win     window.Window
	session *desktop.Session
	model   *nativeui.TrayModel
	tray    window.Tray
	mu      sync.Mutex
	flyout  window.Flyout
}

func trayLocale(saved string, preferred func() []string) string {
	if saved == "system" || saved == "" {
		if languages := preferred(); len(languages) > 0 {
			return i18n.Match(languages[0])
		}
	}
	return i18n.Match(saved)
}

func trayMenu(locale string, show func()) []window.MenuItem {
	labels := i18n.ForTray(locale)
	return []window.MenuItem{
		{Label: fmt.Sprintf(labels.ShowApp, appName), OnClick: show},
		{Separator: true},
		{Label: fmt.Sprintf(labels.QuitApp, appName), Quit: true},
	}
}

func (c *trayController) snapshot() nativeui.TraySnapshot {
	st := c.session.TrayStatus()
	return nativeui.TraySnapshot{
		Locale:        trayLocale(st.Locale, c.app.PreferredLanguages),
		Project:       st.Project,
		Model:         st.Model,
		AccountName:   st.AccountName,
		AccountStatus: st.AccountStatus,
		AllowWrite:    st.AllowWrite,
		BrowserHost:   st.BrowserHost,
		TasksRunning:  st.TasksRunning,
		TasksPaused:   st.TasksPaused,
		TasksQueued:   st.TasksQueued,
		TasksTotal:    st.TasksTotal,
		SyncStatus:    st.SyncStatus,
		WindowVisible: c.win.IsVisible(),
	}
}

func (c *trayController) closeFlyout() {
	c.mu.Lock()
	current := c.flyout
	c.flyout = nil
	c.mu.Unlock()
	if current != nil {
		current.Close()
	}
}

func (c *trayController) clearFlyout(target window.Flyout) {
	c.mu.Lock()
	if c.flyout == target {
		c.flyout = nil
	}
	c.mu.Unlock()
}

func (c *trayController) showWindow() {
	c.closeFlyout()
	c.win.Show()
}

func (c *trayController) toggleFlyout() {
	c.mu.Lock()
	open := c.flyout != nil
	c.mu.Unlock()
	if open {
		c.closeFlyout()
		return
	}
	c.model.Update(c.snapshot())
	c.model.SetNotice("")
	opened, err := c.tray.OpenFlyout(window.FlyoutOptions{
		Width:     300,
		Height:    290,
		Gap:       4,
		Focusable: true,
		Shadow:    true,
		Popover:   true,
		Content:   c.model.View,
	})
	if err != nil {
		return
	}
	c.mu.Lock()
	c.flyout = opened
	c.mu.Unlock()
	opened.OnClosed(func() { c.clearFlyout(opened) })
}

func attachTray(app window.App, w window.Window, session *desktop.Session) {
	ctrl := &trayController{app: app, win: w, session: session}
	ctrl.model = nativeui.NewTrayModel(ctrl.snapshot(), nativeui.TrayActions{
		ShowWindow: ctrl.showWindow,
		HideWindow: w.Hide,
		SyncSettings: func() {
			go session.SyncSettingsFromTray(context.Background())
		},
		Refresh: ctrl.snapshot,
		Quit: func() {
			ctrl.closeFlyout()
			app.Quit()
		},
	})

	icon, template := nativeui.TrayIcon()
	tray, err := app.NewTray(window.TrayOptions{
		ID:             "kipivo",
		Icon:           icon,
		IconIsTemplate: template,
		ToolTip:        appName,
	})
	if err != nil {
		return
	}
	ctrl.tray = tray

	tray.OnClick(ctrl.toggleFlyout)
	tray.OnRightClick(func() {
		ctrl.closeFlyout()
		// Read the current preference each time, including after a settings sync.
		locale := trayLocale(session.TrayStatus().Locale, app.PreferredLanguages)
		tray.PopUpMenu(trayMenu(locale, ctrl.showWindow))
	})
	app.OnWillQuit(func() {
		ctrl.closeFlyout()
		tray.Destroy()
	})
}
