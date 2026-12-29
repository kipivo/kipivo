// Package nativeui builds native views without depending on host state or WebView bindings.
package nativeui

import (
	_ "embed"
	"runtime"
)

// The color images are the 256px and 32px PNG frames from the shipped icon.icns.
// The template uses the same four vector paths without the white background.
var (
	//go:embed icons/app.png
	appIcon []byte
	//go:embed icons/tray.png
	trayIcon []byte
	//go:embed icons/tray-template.png
	trayTemplate []byte
)

// AppIcon returns the window and development Dock image. Treat it as read-only.
func AppIcon() []byte { return appIcon }

// TrayIcon returns the image and whether the OS should tint it as a template.
func TrayIcon() ([]byte, bool) {
	if runtime.GOOS == "darwin" {
		return trayTemplate, true
	}
	return trayIcon, false
}
