package window

import (
	"context"
	"io/fs"
	"os"
	goruntime "runtime"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// Stream is the streaming parameter of a bound method. MyGo's binder reads
// method signatures by reflection and accepts only its own concrete channel
// type, so this stays an alias rather than an interface: a different runtime
// replaces this line and the shell methods that carry it.
type Stream[T any] = mygo.Channel[T]

// New returns the MyGo runtime. devPort is the Vite port a development build
// may load; release builds ignore it.
func New(devPort string) App { return runtime{devPort: devPort} }

// CheckProductionBuild runs only in the short-lived packaging probe. MyGo
// also accepts an environment override, which must not mask a missing linker flag.
func CheckProductionBuild() bool {
	return os.Unsetenv("MYGO_ENV") == nil && !mygo.IsDev()
}

// Native returns the runtime's system dialogs. appTitle names the prompt the
// way the application is named.
func Native(appTitle string) Dialogs { return native{appTitle: appTitle} }

type runtime struct{ devPort string }

func (runtime) Name(name string)             { mygo.App.SetName(name) }
func (runtime) Version(version string)       { mygo.App.SetVersion(version) }
func (runtime) PreferredLanguages() []string { return mygo.App.PreferredLanguages() }
func (runtime) Bind(surface any)             { mygo.Bind(surface) }
func (runtime) Ready(fn func())              { mygo.App.WhenReady(fn) }
func (runtime) OnWillQuit(fn func())         { mygo.App.OnWillQuit(func(*mygo.QuitEvent) { fn() }) }
func (runtime) Quit()                        { mygo.App.Quit() }
func (runtime) Assets(site fs.FS) error      { mygo.SetFrontend(site); return nil }

func (r runtime) Run() error {
	// Only a development binary compiled by scripts/dev.ts may use Vite, and
	// the WebView never supplies the address.
	_ = os.Unsetenv("MYGO_DEV_URL")
	if mygo.IsDev() && r.devPort != "" {
		_ = os.Setenv("MYGO_DEV_URL", "http://127.0.0.1:"+r.devPort)
	}
	return mygo.App.Run()
}

func (runtime) Open(options Options) (Window, error) {
	w := mygo.NewWindow(windowOptions(options))
	// Let Finder and the Dock use the signed bundle's multi-resolution icon.
	// A development host launched by go run has no application bundle.
	if len(options.Icon) != 0 {
		if goruntime.GOOS == "darwin" && mygo.IsDev() {
			_ = mygo.App.Dock.SetIcon(options.Icon)
		} else if goruntime.GOOS == "windows" {
			_ = w.SetIcon(options.Icon)
		}
	}
	return webview{w: w}, nil
}

func (runtime) NewTray(options TrayOptions) (Tray, error) {
	t, err := mygo.NewTray(mygo.TrayOptions{
		ID:             options.ID,
		Icon:           options.Icon,
		IconIsTemplate: options.IconIsTemplate,
		ToolTip:        options.ToolTip,
	})
	if err != nil {
		return nil, err
	}
	return &trayHandle{t: t}, nil
}

func (h *trayHandle) PopUpMenu(entries []MenuItem) {
	if len(entries) == 0 {
		return
	}
	items := make([]*mygo.MenuItem, 0, len(entries))
	for _, item := range entries {
		switch {
		case item.Separator:
			items = append(items, mygo.Separator())
		case item.Quit:
			items = append(items, &mygo.MenuItem{Role: mygo.RoleQuit, Label: item.Label})
		default:
			fn := item.OnClick
			items = append(items, &mygo.MenuItem{
				Label: item.Label,
				Click: func(*mygo.MenuItem, *mygo.Window) {
					if fn != nil {
						fn()
					}
				},
			})
		}
	}
	h.t.SetMenu(mygo.NewMenu(items))
	defer h.t.SetMenu(nil)
	h.t.PopUpMenu()
}

// windowOptions maps Kipivo's window to the runtime's. It stays separate from
// Open so tests can check the mapping without a display.
func windowOptions(o Options) mygo.WindowOptions {
	opts := mygo.WindowOptions{
		Title: o.Title, Width: o.Width, Height: o.Height,
		MinWidth: o.MinWidth, MinHeight: o.MinHeight, Hidden: o.Hidden,
		TitleBarHeight: o.TitleBarHeight, BackgroundColor: o.Background,
		Page: mygo.PageOptions{DevTools: mygo.DevToolsDisabled},
	}
	if o.DevTools {
		opts.Page.DevTools = mygo.DevToolsEnabled
	}
	if o.InsetTitleBar {
		opts.TitleBarStyle = mygo.TitleBarHiddenInset
		opts.TrafficLightPosition = &mygo.Point{X: o.InsetX, Y: o.InsetY}
	}
	return opts
}

type webview struct{ w *mygo.Window }

func (v webview) Load(path string) error { return v.w.Page().LoadURL(path) }
func (v webview) LoadDocument(html, base string) error {
	v.w.Page().LoadHTML(html, base)
	return nil
}

func (v webview) RefuseNavigation() {
	page := v.w.Page()
	page.OnWillNavigate(func(e *mygo.NavigateEvent) { e.PreventDefault() })
	page.SetWindowOpenHandler(func(mygo.WindowOpenRequest) *mygo.WindowOptions { return nil })
}

func (v webview) Evaluate(ctx context.Context, script string) (any, error) {
	return v.w.Page().EvalContext(ctx, script)
}

func (v webview) SetSize(width, height int) { v.w.SetSize(width, height) }

func (v webview) Focus() { v.w.Focus() }

func (v webview) Show() {
	v.w.Show()
	v.w.Focus()
}

func (v webview) Hide() { v.w.Hide() }

func (v webview) IsVisible() bool { return v.w.IsVisible() }

func (v webview) CapturePage() ([]byte, error) { return v.w.CapturePage() }

type trayHandle struct {
	t *mygo.Tray
}

func (h *trayHandle) OnClick(fn func())      { h.t.OnClick(fn) }
func (h *trayHandle) OnRightClick(fn func()) { h.t.OnRightClick(fn) }
func (h *trayHandle) SetToolTip(tip string)  { h.t.SetToolTip(tip) }
func (h *trayHandle) Destroy()               { h.t.Destroy() }

func (h *trayHandle) OpenFlyout(options FlyoutOptions) (Flyout, error) {
	w := mygo.NewFlyout(mygo.FlyoutOptions{
		Tray:      h.t,
		Placement: mygo.PlacementBottom,
		Gap:       options.Gap,
		Width:     options.Width,
		Height:    options.Height,
		Focusable: options.Focusable,
		Shadow:    options.Shadow,
		Popover:   options.Popover,
		Content:   ui.View(options.Content),
	})
	return flyoutHandle{w: w}, nil
}

type flyoutHandle struct{ w *mygo.Window }

func (f flyoutHandle) Close()             { f.w.Close() }
func (f flyoutHandle) OnClosed(fn func()) { f.w.OnClosed(fn) }

type native struct{ appTitle string }

func (n native) Open(ctx context.Context, folder bool, title string) (string, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: mygo.CallerWindow(ctx), Directory: folder, Title: title,
	})
	if err != nil || len(paths) != 1 {
		return "", err
	}
	return paths[0], nil
}

func (n native) Ask(ctx context.Context, title, detail, accept, cancel string) (bool, error) {
	result, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent: mygo.CallerWindow(ctx), Type: mygo.MessageWarning,
		Title: n.appTitle, Message: title, Detail: detail,
		Buttons: []string{cancel, accept}, CancelButton: 0, DefaultButton: 0,
	})
	if err != nil || ctx.Err() != nil {
		return false, err
	}
	return result.Button == 1, nil
}

func (native) OpenExternal(url string) error { return mygo.Shell.OpenExternal(url) }
func (native) RevealItem(path string) error  { return mygo.Shell.RevealItem(path) }
func (native) TrashItem(path string) error   { return mygo.Shell.TrashItem(path) }
