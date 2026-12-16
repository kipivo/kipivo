package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"github.com/egoist/mygo"

	"kipivo.local/kipivo/internal/account"
	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

const themeFileName = "theme"

// Set with -X main.packagedAccountURL during release packaging. Development
// builds keep the loopback default when both settings are empty.
var packagedAccountURL string

func accountServiceURL() string {
	if origin := strings.TrimSpace(os.Getenv("KIPIVO_ACCOUNT_URL")); origin != "" {
		return origin
	}
	return packagedAccountURL
}

type Desktop struct {
	dataDir        string
	applyTheme     func(mygo.ThemeSource)
	openAtLogin    func() bool
	setOpenAtLogin func(bool) error
}

type BuildInfo struct {
	Version   string `json:"version"`
	Platform  string `json:"platform"`
	Arch      string `json:"arch"`
	GoVersion string `json:"goVersion"`
}

func parseThemeSource(raw string) mygo.ThemeSource {
	switch strings.TrimSpace(raw) {
	case string(mygo.ThemeLight):
		return mygo.ThemeLight
	case string(mygo.ThemeDark):
		return mygo.ThemeDark
	default:
		return mygo.ThemeSystem
	}
}

func loadNativeTheme(dataDir string) mygo.ThemeSource {
	if dataDir == "" {
		return mygo.ThemeSystem
	}
	raw, err := os.ReadFile(filepath.Join(dataDir, themeFileName))
	if err != nil {
		return mygo.ThemeSystem
	}
	return parseThemeSource(string(raw))
}

func saveNativeTheme(dataDir string, source mygo.ThemeSource) error {
	if dataDir == "" {
		return nil
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dataDir, themeFileName), []byte(string(source)+"\n"), 0o600)
}

// Info exposes only the build metadata shown in the About view.
func (Desktop) Info() BuildInfo {
	return BuildInfo{
		Version:   mygo.App.Version(),
		Platform:  runtime.GOOS,
		Arch:      runtime.GOARCH,
		GoVersion: runtime.Version(),
	}
}

// SetTheme persists the user's appearance preference for native window chrome and
// updates the running app theme source immediately.
func (d Desktop) SetTheme(theme string) (string, error) {
	source := parseThemeSource(theme)
	if err := saveNativeTheme(d.dataDir, source); err != nil {
		return "", err
	}
	if d.applyTheme != nil {
		d.applyTheme(source)
	}
	return string(source), nil
}

// OpenAtLogin reports whether Kipivo is configured to launch automatically at OS login.
func (d Desktop) OpenAtLogin() bool {
	if d.openAtLogin == nil {
		return false
	}
	return d.openAtLogin()
}

// SetOpenAtLogin enables or disables launching Kipivo automatically at OS login.
func (d Desktop) SetOpenAtLogin(enabled bool) (bool, error) {
	if d.setOpenAtLogin == nil {
		return false, nil
	}
	if err := d.setOpenAtLogin(enabled); err != nil {
		return d.OpenAtLogin(), err
	}
	return d.OpenAtLogin(), nil
}

type desktopApp struct {
	dataDir          string
	pageSession      *mygo.Session
	devDB            *provider.DevCredentialDB
	workspace        *workspaceHost
	account          *Account
	stopWatching     context.CancelFunc
	cleanupOnce      sync.Once
	confirmQuit      func(activeRuns, enabledSchedules int) bool
	wasOpenedAtLogin func() bool
	openAtLogin      func() bool
	setOpenAtLogin   func(bool) error

	winMu   sync.Mutex
	mainWin *mygo.Window

	trayMu sync.Mutex
	tray   *mygo.Tray
}

func newDesktopApp(ctx context.Context, config desktopConfig) (*desktopApp, context.Context) {
	dataDir := config.dataDir
	accountDir := ""
	if dataDir != "" {
		accountDir = filepath.Join(dataDir, "account")
	}
	credentials := config.credentials
	workspace := &workspaceHost{headless: config.headless, remote: config.remote, root: dataDir, credentials: credentials, development: config.devSession != ""}
	accountBridge := &Account{
		client:      account.NewProfileClient(credentials(storage.DesktopIdentifier+".account"), accountDir),
		baseURL:     config.baseURL,
		host:        workspace,
		openBrowser: mygo.Shell.OpenExternal,
	}

	watchCtx, stopWatching := context.WithCancel(ctx)
	app := &desktopApp{
		dataDir:      dataDir,
		workspace:    workspace,
		account:      accountBridge,
		stopWatching: stopWatching,
	}
	if config.devSession != "" {
		// OS login items would relaunch without the dev launcher's environment.
		if !config.headless {
			app.pageSession = mygo.NewSession(config.devSession)
		}
		app.devDB = config.devDB
	} else {
		app.wasOpenedAtLogin = mygo.App.WasOpenedAtLogin
		app.openAtLogin = mygo.App.OpenAtLogin
		app.setOpenAtLogin = mygo.App.SetOpenAtLogin
	}
	app.confirmQuit = app.confirmQuitDialog
	accountBridge.focusWindow = app.focusMainWindow
	go accountBridge.watchBackgroundSession(watchCtx)
	return app, watchCtx
}

func formatQuitPrompt(activeRuns, enabledSchedules int) (message, detail string) {
	switch {
	case activeRuns == 0 && enabledSchedules == 0:
		return "暂时无法确认后台任务状态。", "退出可能中断正在运行的任务并暂停定时任务。仅关闭窗口可继续在后台运行。"
	case activeRuns > 0 && enabledSchedules > 0:
		message = fmt.Sprintf("当前有 %d 个正在进行的任务和 %d 个已启用的定时任务。", activeRuns, enabledSchedules)
	case activeRuns > 0:
		message = fmt.Sprintf("当前有 %d 个正在进行的任务。", activeRuns)
	default:
		message = fmt.Sprintf("当前有 %d 个已启用的定时任务。", enabledSchedules)
	}
	detail = "退出后运行中的任务将被中断，定时任务将暂停直到下次打开 Kipivo。仅关闭窗口可继续在后台运行。"
	return message, detail
}

func (a *desktopApp) confirmQuitDialog(activeRuns, enabledSchedules int) bool {
	a.winMu.Lock()
	parent := a.mainWin
	a.winMu.Unlock()

	message, detail := formatQuitPrompt(activeRuns, enabledSchedules)
	res, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:             parent,
		Type:               mygo.MessageWarning,
		Title:              "确认退出 Kipivo",
		Message:            message,
		Detail:             detail,
		Buttons:            []string{"取消", "仍然退出"},
		DefaultButton:      0,
		CancelButton:       0,
		DestructiveButtons: []int{1},
	})
	return err == nil && res.Button == 1
}

func (a *desktopApp) shouldAllowQuit(sessionEnding bool) bool {
	if sessionEnding || a.workspace != nil && a.workspace.remote {
		return true
	}
	work, err := a.account.activeWorkSummary()
	if err == nil && work.activeRuns == 0 && work.enabledSchedules == 0 {
		return true
	}
	return a.confirmQuit != nil && a.confirmQuit(work.activeRuns, work.enabledSchedules)
}

func (a *desktopApp) cleanup() {
	a.cleanupOnce.Do(func() {
		a.stopWatching()
		a.destroyTray()
		a.account.shutdown()
		if a.devDB != nil {
			if err := a.devDB.Close(); err != nil {
				log.Print("development credential database close failed")
			}
		}
	})
}

func (a *desktopApp) focusMainWindow() {
	a.winMu.Lock()
	w := a.mainWin
	a.winMu.Unlock()
	if w != nil {
		w.Focus()
	}
}

func (a *desktopApp) openMainWindow() {
	a.winMu.Lock()
	existing := a.mainWin
	a.winMu.Unlock()
	if existing != nil {
		existing.Show()
		existing.Focus()
		return
	}
	window := a.account.openWindow()
	w := mygo.NewWindow(mygo.WindowOptions{
		Title: "Kipivo",
		URL:   "/",
		Page:  mygo.PageOptions{Session: a.pageSession},
		Width: 1000, Height: 680,
		MinWidth: 480, MinHeight: 440,
		BackgroundColor: "light-dark(#faf9f7, #171615)",
		StateKey:        "main",
		TitleBarStyle:   mygo.TitleBarHiddenInset,
		Hidden:          true,
	})
	w.OnReadyToShow(func() {
		w.Show()
	})
	w.OnClosed(func() {
		a.winMu.Lock()
		closed := a.mainWin == w
		if closed {
			a.mainWin = nil
		}
		a.winMu.Unlock()
		if closed {
			a.account.lockWindow(window)
		}
	})
	a.winMu.Lock()
	a.mainWin = w
	a.winMu.Unlock()
}

func (a *desktopApp) bindAndRegister(watchCtx context.Context) {
	mygo.Intercept(a.account.requireSession)
	mygo.Bind(
		Desktop{
			dataDir:        a.dataDir,
			applyTheme:     mygo.Theme.SetSource,
			openAtLogin:    a.openAtLogin,
			setOpenAtLogin: a.setOpenAtLogin,
		},
		&a.workspace.chat,
		&a.workspace.providers,
		&a.workspace.permissions,
		&a.workspace.bots,
		&a.workspace.schedules,
		&a.workspace.automations,
		a.account,
	)
	mygo.App.OnNotificationClick(func(id string) {
		if a.account.selectNotification(id) {
			a.openMainWindow()
		}
	})
	mygo.App.OnSecondInstance(func(_ []string, _ string) {
		a.openMainWindow()
	})
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if !hasVisibleWindows {
			a.openMainWindow()
		}
	})
	// Keep the process running when the last window closes so active runs,
	// scheduled work and background session verification continue (ADR 0007).
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		if !a.shouldAllowQuit(e.SessionEnding) {
			e.PreventDefault()
		}
	})
	mygo.App.OnWillQuit(func(_ *mygo.QuitEvent) {
		a.cleanup()
	})
	mygo.App.WhenReady(func() {
		a.setupTray(watchCtx)
		if a.wasOpenedAtLogin != nil && a.wasOpenedAtLogin() {
			// Silent login-item launch: stay in the menu bar and verify the
			// stored session in the background before starting scheduled work.
			go a.account.activateAtLogin(watchCtx)
			return
		}
		a.openMainWindow()
	})
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--daemon" && os.Getenv("MYGO_GENERATE") == "" {
		if err := runDaemon(); err != nil {
			log.Fatal("Kipivo daemon unavailable")
		}
		return
	}
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}

	config, err := resolveDesktopConfig()
	if err != nil {
		log.Fatal(err)
	}
	if config.devDB != nil {
		log.Print("Development session and model credentials use isolated SQLite storage. Use test accounts and keys only.")
	}
	if config.dataDir != "" {
		// Apply saved theme before App.Run so the initial native window chrome and
		// background match the user's preference from the very first frame.
		mygo.Theme.SetSource(loadNativeTheme(config.dataDir))
	}

	status, inspectErr := localrpc.Inspect(context.Background(), config.dataDir)
	if errors.Is(inspectErr, localrpc.ErrIncompatible) || (inspectErr == nil && status.Version != mygo.App.Version()) {
		log.Fatal("Incompatible Kipivo daemon. Stop it before opening this version.")
	}
	config.remote = inspectErr == nil
	app, watchCtx := newDesktopApp(context.Background(), config)
	defer app.cleanup()
	app.bindAndRegister(watchCtx)

	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
