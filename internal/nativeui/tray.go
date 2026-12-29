package nativeui

import (
	"fmt"
	"runtime"

	s "github.com/egoist/mygo/style"
	mgui "github.com/egoist/mygo/ui"

	"kipivo/internal/i18n"
)

// TraySnapshot is the read-only workspace state rendered inside the system tray
// popover. All fields are plain display values without secrets or raw paths.
type TraySnapshot struct {
	Locale        string
	Project       string
	Model         string
	AccountName   string
	AccountStatus string // "setup", "local", "signedIn", "offline"
	AllowWrite    bool
	BrowserHost   string
	TasksRunning  bool
	TasksPaused   bool
	TasksQueued   int
	TasksTotal    int
	SyncStatus    string // "local", "synced", "offline", "error"
	WindowVisible bool
}

// TrayActions are host callbacks triggered by buttons in the tray popover.
type TrayActions struct {
	ShowWindow   func()
	HideWindow   func()
	SyncSettings func()
	Refresh      func() TraySnapshot
	Quit         func()
}

// TrayModel holds reactive state for the native system tray popover view.
type TrayModel struct {
	snapshot *mgui.Signal[TraySnapshot]
	notice   *mgui.Signal[string]
	actions  TrayActions
}

func NewTrayModel(initial TraySnapshot, actions TrayActions) *TrayModel {
	return &TrayModel{
		snapshot: mgui.NewSignal(initial),
		notice:   mgui.NewSignal(""),
		actions:  actions,
	}
}

func (m *TrayModel) Update(next TraySnapshot) {
	if m.snapshot.Peek().Locale != next.Locale {
		m.notice.Set("")
	}
	m.snapshot.Set(next)
}
func (m *TrayModel) SetNotice(text string) { m.notice.Set(text) }

func (snap TraySnapshot) accountSummary() string {
	l := i18n.ForTray(snap.Locale)
	switch snap.AccountStatus {
	case "signedIn":
		if snap.AccountName != "" {
			return l.SignedIn + " · " + snap.AccountName
		}
		return l.SignedIn
	case "offline":
		return l.Offline
	case "local":
		return l.LocalProfile
	default:
		return l.Setup
	}
}

func (snap TraySnapshot) projectSummary() string {
	if snap.Project != "" {
		return snap.Project
	}
	return i18n.ForTray(snap.Locale).NoProject
}

func (snap TraySnapshot) modelSummary() string {
	if snap.Model != "" {
		return snap.Model
	}
	return i18n.ForTray(snap.Locale).NoModel
}

func (snap TraySnapshot) accessSummary() string {
	l := i18n.ForTray(snap.Locale)
	mode := l.ReadOnly
	if snap.AllowWrite {
		mode = l.WorkspaceEdit
	}
	if snap.BrowserHost != "" {
		return mode + " · " + snap.BrowserHost
	}
	return mode
}

func (snap TraySnapshot) tasksSummary() string {
	l := i18n.ForTray(snap.Locale)
	status := l.TasksIdle
	if snap.TasksRunning {
		status = l.TasksRunning
	} else if snap.TasksPaused {
		status = l.TasksPaused
	}
	if snap.TasksTotal > 0 {
		return fmt.Sprintf("%s (%d/%d)", status, snap.TasksQueued, snap.TasksTotal)
	}
	return status
}

func (snap TraySnapshot) syncSummary() string {
	l := i18n.ForTray(snap.Locale)
	switch snap.SyncStatus {
	case "synced":
		return l.SyncSynced
	case "offline":
		return l.SyncOffline
	case "error":
		return l.SyncError
	default:
		return l.SyncLocal
	}
}

func (snap TraySnapshot) windowActionLabel() string {
	l := i18n.ForTray(snap.Locale)
	if snap.WindowVisible {
		return l.HideWindow
	}
	return l.ShowWindow
}

var (
	trayBox      = s.Of(s.Width(s.Fill), s.Height(s.Fill), s.Padding(14), s.Gap(10))
	trayHeader   = s.Of(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8))
	trayTitle    = s.Of(s.FontSize(15), s.FontWeight(s.Bold))
	traySubtitle = s.Of(s.FontSize(11), s.TextColor(s.Palette.TextMuted))
	trayCard     = s.Of(
		s.Padding(10),
		s.Gap(6),
		s.Radius(8),
		s.Background(s.Palette.Surface),
		s.BorderWidth(1),
		s.BorderColor(s.Palette.Border),
	)
	trayInfoRow = s.Of(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8))
	trayKey     = s.Of(s.FontSize(12), s.TextColor(s.Palette.TextMuted), s.Width(s.Px(68)))
	trayValue   = s.Of(s.FontSize(12), s.FontWeight(s.Medium), s.Grow(1))
	trayActions = s.Of(s.Direction(s.Horizontal), s.Gap(8), s.Align(s.Center))
	trayFooter  = s.Of(s.Direction(s.Horizontal), s.Gap(8), s.Align(s.Center))
	trayMuted   = s.Of(s.FontSize(11), s.TextColor(s.Palette.TextMuted), s.Grow(1))
	trayGrowCol = s.Of(s.Grow(1), s.Gap(2))
)

func trayPanelStyle(vibrant bool) s.Attr {
	switch {
	case vibrant:
		return trayBox
	case runtime.GOOS == "windows":
		return s.Of(trayBox, s.Background(s.Palette.Surface))
	default:
		return s.Of(
			trayBox,
			s.Background(s.Palette.Surface),
			s.Radius(10),
			s.BorderWidth(1),
			s.BorderColor(s.Palette.Border),
		)
	}
}

func (m *TrayModel) labels() i18n.Tray { return i18n.ForTray(m.snapshot.Get().Locale) }

func (m *TrayModel) toggleWindow() {
	snap := m.snapshot.Peek()
	if snap.WindowVisible {
		if m.actions.HideWindow != nil {
			m.actions.HideWindow()
		}
		snap.WindowVisible = false
	} else {
		if m.actions.ShowWindow != nil {
			m.actions.ShowWindow()
		}
		snap.WindowVisible = true
	}
	m.snapshot.Set(snap)
}

func (m *TrayModel) renderHeader() {
	mgui.Row().Style(trayHeader).Children(func() {
		mgui.Column().Style(trayGrowCol).Children(func() {
			mgui.Text(func() string { return m.labels().Title }).Style(trayTitle)
			mgui.Text(func() string { return m.snapshot.Get().accountSummary() }).Style(traySubtitle)
		})
		mgui.Button(func() string { return m.labels().Refresh }).OnClick(func() {
			if m.actions.Refresh != nil {
				next := m.actions.Refresh()
				m.Update(next)
				m.notice.Set(i18n.ForTray(next.Locale).Refreshed)
			}
		})
	})
}

func renderInfoRow(key, value func() string) {
	mgui.Row().Style(trayInfoRow).Children(func() {
		mgui.Text(key).Style(trayKey)
		mgui.Text(value).Style(trayValue)
	})
}

func (m *TrayModel) renderSummaryCard() {
	mgui.Column().Style(trayCard).Children(func() {
		renderInfoRow(
			func() string { return m.labels().Project },
			func() string { return m.snapshot.Get().projectSummary() },
		)
		renderInfoRow(
			func() string { return m.labels().Model },
			func() string { return m.snapshot.Get().modelSummary() },
		)
		renderInfoRow(
			func() string { return m.labels().Permissions },
			func() string { return m.snapshot.Get().accessSummary() },
		)
		renderInfoRow(
			func() string { return m.labels().Tasks },
			func() string { return m.snapshot.Get().tasksSummary() },
		)
	})
}

func (m *TrayModel) renderActions() {
	mgui.Row().Style(trayActions).Children(func() {
		mgui.PrimaryButton(func() string { return m.snapshot.Get().windowActionLabel() }).
			OnClick(m.toggleWindow)
		mgui.Spacer()
		mgui.Button(func() string { return m.labels().SyncNow }).
			Disabled(func() bool { return m.snapshot.Get().AccountStatus != "signedIn" }).
			OnClick(func() {
				if m.actions.SyncSettings != nil {
					m.actions.SyncSettings()
					m.notice.Set(i18n.ForTray(m.snapshot.Peek().Locale).SyncedNotice)
				}
			})
	})
}

func (m *TrayModel) renderFooter() {
	mgui.Row().Style(trayFooter).Children(func() {
		mgui.Text(func() string {
			if msg := m.notice.Get(); msg != "" {
				return msg
			}
			return m.snapshot.Get().syncSummary()
		}).Style(trayMuted)
		mgui.Button(func() string { return m.labels().Quit }).OnClick(func() {
			if m.actions.Quit != nil {
				m.actions.Quit()
			}
		})
	})
}

// View builds the reactive native UI tree for the tray popover.
func (m *TrayModel) View() {
	c := mgui.Current()
	c.Root().Style(s.Background(s.Transparent))
	vibrant := c.Vibrancy()

	mgui.Column().Style(s.Dynamic(func() s.Attr { return trayPanelStyle(vibrant.Get()) })).Children(func() {
		m.renderHeader()
		m.renderSummaryCard()
		m.renderActions()
		mgui.Divider()
		m.renderFooter()
	})
}
