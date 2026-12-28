// Package window is the only place Kipivo talks to the WebView runtime that
// draws its desktop window. Host logic, the IPC surface and the bundled page
// reach it through these interfaces, so replacing the runtime means rewriting
// the adapter files in this directory and nothing else.
package window

import (
	"context"
	"io/fs"
)

// Options describe the one window Kipivo opens.
type Options struct {
	Title               string
	Icon                []byte // PNG for the taskbar or an unbundled development app.
	Width, Height       int
	MinWidth, MinHeight int
	// Hidden creates the window without showing it.
	Hidden bool
	// InsetTitleBar hides the title bar and places the window controls
	// inside the page at InsetX, InsetY.
	InsetTitleBar  bool
	InsetX, InsetY int
	TitleBarHeight int
	// Background is the colour shown until the page paints.
	Background string
	// DevTools stays off in every window Kipivo ships: the page shows model
	// output, and an inspector would expose the bound methods to it.
	DevTools bool
}

// Window is a top-level window showing the bundled page.
type Window interface {
	// Load shows a page of the bundled frontend; "/" is its index.
	Load(path string) error
	// LoadDocument shows HTML directly, for fixtures that are not shipped.
	LoadDocument(html, base string) error
	// RefuseNavigation keeps the window on the document it was given: page
	// content cannot navigate away or open a window, so text the page shows
	// cannot take the session to another origin.
	RefuseNavigation()
	// Evaluate runs script in the page and returns its value.
	Evaluate(ctx context.Context, script string) (any, error)
	// SetSize resizes the window to width by height.
	SetSize(width, height int)
	// Focus brings the window to the front. A covered window keeps running,
	// but the page stops painting, so anything that reads rendered text waits
	// for Focus first.
	Focus()
	// Show makes the window visible and brings it forward.
	Show()
	// Hide hides the window without destroying its WebView state.
	Hide()
	// IsVisible reports whether the window is currently visible.
	IsVisible() bool
	// CapturePage returns a PNG of the window as it is drawn.
	CapturePage() ([]byte, error)
}

// MenuItem describes one entry in a native tray menu.
type MenuItem struct {
	Label     string
	Separator bool
	Quit      bool
	OnClick   func()
}

// TrayOptions configures a system tray icon.
type TrayOptions struct {
	ID             string
	Icon           []byte
	IconIsTemplate bool
	ToolTip        string
}

// FlyoutOptions configures a native UI popover anchored to a tray icon.
type FlyoutOptions struct {
	Width, Height int
	Gap           int
	Focusable     bool
	Shadow        bool
	Popover       bool
	Content       func()
}

// Flyout is an open tray popover window.
type Flyout interface {
	Close()
	OnClosed(fn func())
}

// Tray is a menu bar or notification area icon.
type Tray interface {
	OnClick(fn func())
	OnRightClick(fn func())
	PopUpMenu([]MenuItem)
	SetToolTip(tip string)
	OpenFlyout(options FlyoutOptions) (Flyout, error)
	Destroy()
}

// App is the desktop runtime around the window.
type App interface {
	Name(string)
	Version(string)
	PreferredLanguages() []string
	// Assets serve the bundled frontend to pages.
	Assets(site fs.FS) error
	// Bind exposes the IPC surface to the page.
	Bind(surface any)
	// Ready runs fn once the runtime can open windows, on the main thread.
	Ready(fn func())
	// OnWillQuit runs fn before the application exits.
	OnWillQuit(fn func())
	// Open creates a window. Call it from Ready.
	Open(options Options) (Window, error)
	// NewTray creates a menu bar / taskbar tray icon. Call it from Ready.
	NewTray(options TrayOptions) (Tray, error)
	Run() error
	Quit()
}

// Dialogs are the native prompts the host asks for. They display wording the
// host supplies and return the answer; they decide nothing themselves.
type Dialogs interface {
	Open(ctx context.Context, folder bool, title string) (string, error)
	Ask(ctx context.Context, title, detail, accept, cancel string) (bool, error)
	OpenExternal(url string) error
	RevealItem(path string) error
	TrashItem(path string) error
}
