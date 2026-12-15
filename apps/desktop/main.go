package main

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"github.com/egoist/mygo"
	"kipivo.local/desktop/internal/account"
	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/scheduler"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/storage/sqlite"
	"kipivo.local/desktop/internal/tools"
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

	creds := provider.NewOSCredentialStore(sqlite.AppIdentifier)
	accountBridge := &Account{client: account.NewProfileClient(creds, dataDir), baseURL: os.Getenv("KIPIVO_ACCOUNT_URL")}
	mygo.Intercept(accountBridge.requireSession)
	chatBridge := &Chat{}
	providerBridge := &Providers{}
	permissionsBridge := &Permissions{}
	botsBridge := &Bots{}
	schedulesBridge := &Schedules{}
	var closeStore func() error
	if dataDirErr != nil {
		chatBridge.initErr = dataDirErr
		providerBridge.initErr = dataDirErr
		permissionsBridge.initErr = dataDirErr
		botsBridge.initErr = dataDirErr
		schedulesBridge.initErr = dataDirErr
	} else if store, err := sqlite.Open(context.Background(), dataDir); err != nil {
		chatBridge.initErr = err
		providerBridge.initErr = err
		permissionsBridge.initErr = err
		botsBridge.initErr = err
		schedulesBridge.initErr = err
	} else {
		queue, queueErr := account.OpenOfflineSyncQueue(dataDir)
		if queueErr != nil {
			log.Print("preference queue unavailable")
		} else {
			accountBridge.queue = queue
		}
		grantStore := store.GrantStore()
		evaluator := permissions.NewEvaluator(grantStore)
		runMgr := agent.NewManager(store, provider.NewFixtureAdapter(provider.FixtureProviderID))
		runMgr.SetToolRuntime(tools.NewDefaultRegistry(nil), evaluator, &tools.ProviderScopedExecutor{
			FixtureProviderID: provider.FixtureProviderID,
			Fixture:           tools.NewFixtureWebExecutor(),
			Live:              tools.NewLiveWebExecutor(os.Getenv("KIPIVO_SEARCH_ENDPOINT"), nil),
		})
		runMgr.SetEventSink(func(ev storage.RunEvent) {
			if accountBridge.active.Load() != nil {
				_ = ChatRunEvent.Broadcast(ev)
			}
		})
		if err := runMgr.RecoverInterrupted(context.Background()); err != nil {
			log.Printf("recover interrupted runs: %v", err)
		}
		if _, _, err := sqlite.SweepPendingCleanups(context.Background(), store, dataDir, os.Remove); err != nil {
			log.Printf("sweep pending attachment cleanups: %v", err)
		}
		chatSvc := chat.NewService(store)
		schedSvc := scheduler.NewService(store, chatSvc, runMgr)

		chatBridge.service = chatSvc
		chatBridge.runs = runMgr
		chatBridge.store = store
		chatBridge.dataDir = dataDir
		providerBridge.store = store
		providerBridge.creds = creds
		providerBridge.runs = runMgr
		permissionsBridge.store = store
		permissionsBridge.grants = grantStore
		permissionsBridge.evaluator = evaluator
		botsBridge.store = store
		botsBridge.grants = grantStore
		botsBridge.evaluator = evaluator
		schedulesBridge.store = store
		schedulesBridge.service = schedSvc
		schedSvc.OnResult = schedulesBridge.notify
		// Load saved providers and reconcile interrupted occurrences BEFORE starting the scheduler (0.1.5 G7).
		if err := providerBridge.loadSaved(context.Background()); err != nil {
			log.Printf("load saved providers: %v", err)
		}
		if err := schedSvc.RecoverInterruptedOccurrences(context.Background()); err != nil {
			log.Printf("recover interrupted occurrences: %v", err)
		}
		schedSvc.Start(context.Background())
		closeStore = func() error {
			if err := schedSvc.Shutdown(context.Background()); err != nil {
				return err
			}
			return store.Close()
		}
	}

	var closeOnce sync.Once
	cleanup := func() {
		closeOnce.Do(func() {
			if closeStore != nil {
				_ = closeStore()
			}
		})
	}
	defer cleanup()

	var (
		winMu   sync.Mutex
		mainWin *mygo.Window
	)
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
			Title: "Kipivo Next",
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
				accountBridge.active.Store(nil)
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
		chatBridge,
		providerBridge,
		permissionsBridge,
		botsBridge,
		schedulesBridge,
		accountBridge,
	)
	mygo.App.OnNotificationClick(func(id string) {
		if strings.HasPrefix(id, "occ_") {
			schedulesBridge.selectOccurrence(id)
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
