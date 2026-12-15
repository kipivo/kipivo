package main

import (
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"github.com/egoist/mygo"
	"kipivo.local/desktop/internal/account"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage/sqlite"
)

const themeFileName = "theme"

type Desktop struct {
	dataDir    string
	applyTheme func(mygo.ThemeSource)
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

func main() {
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}

	dataDir, dataDirErr := sqlite.ResolveDataDir(sqlite.AppIdentifier)
	if dataDirErr == nil {
		// Apply saved theme before App.Run so the initial native window chrome and
		// background match the user's preference from the very first frame.
		mygo.Theme.SetSource(loadNativeTheme(dataDir))
	}

	accountDir := ""
	if dataDir != "" {
		accountDir = filepath.Join(dataDir, "account")
	}
	credentials := provider.CredentialStoreFactory(dataDir)
	workspace := &workspaceHost{root: dataDir, credentials: credentials}
	accountBridge := &Account{
		client:      account.NewProfileClient(credentials(sqlite.AppIdentifier+".account"), accountDir),
		baseURL:     os.Getenv("KIPIVO_ACCOUNT_URL"),
		host:        workspace,
		openBrowser: mygo.Shell.OpenExternal,
	}
	mygo.Intercept(accountBridge.requireSession)
	cleanup := accountBridge.shutdown
	defer cleanup()

	var (
		winMu   sync.Mutex
		mainWin *mygo.Window
	)
	accountBridge.focusWindow = func() {
		winMu.Lock()
		w := mainWin
		winMu.Unlock()
		if w != nil {
			w.Focus()
		}
	}
	openMainWindow := func() {
		winMu.Lock()
		existing := mainWin
		winMu.Unlock()
		if existing != nil {
			existing.Show()
			existing.Focus()
			return
		}
		w := mygo.NewWindow(mygo.WindowOptions{
			Title: "Kipivo",
			URL:   "/",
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
			winMu.Lock()
			if mainWin == w {
				accountBridge.lockWindow()
				mainWin = nil
			}
			winMu.Unlock()
		})
		winMu.Lock()
		mainWin = w
		winMu.Unlock()
	}

	mygo.Bind(
		Desktop{dataDir: dataDir, applyTheme: mygo.Theme.SetSource},
		&workspace.chat,
		&workspace.providers,
		&workspace.permissions,
		&workspace.bots,
		&workspace.schedules,
		accountBridge,
	)
	mygo.App.OnNotificationClick(func(id string) {
		if accountBridge.selectNotification(id) {
			openMainWindow()
		}
	})
	mygo.App.OnSecondInstance(func(_ []string, _ string) {
		openMainWindow()
	})
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if !hasVisibleWindows {
			openMainWindow()
		}
	})
	mygo.App.OnWillQuit(func(_ *mygo.QuitEvent) {
		cleanup()
	})
	mygo.App.WhenReady(func() {
		openMainWindow()
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
