package window

import (
	"testing"

	"github.com/egoist/mygo"
)

func TestProductionCheckIgnoresEnvironmentOverride(t *testing.T) {
	t.Setenv("MYGO_ENV", "production")
	if CheckProductionBuild() {
		t.Fatal("an environment override made a test binary look like a release")
	}
}

// The window main.go opens, mapped onto the runtime.
func TestWindowOptions(t *testing.T) {
	opts := windowOptions(Options{
		Title: "Kipivo", Width: 1136, Height: 764, MinWidth: 660, MinHeight: 520,
		InsetTitleBar: true, TitleBarHeight: 50, InsetX: 18, InsetY: 18,
		Background: "#faf9f6",
	})
	if opts.Title != "Kipivo" || opts.Width != 1136 || opts.Height != 764 {
		t.Fatalf("title or size: %#v", opts)
	}
	if opts.MinWidth != 660 || opts.MinHeight != 520 {
		t.Fatalf("minimum size: %d by %d", opts.MinWidth, opts.MinHeight)
	}
	if opts.TitleBarStyle != mygo.TitleBarHiddenInset || opts.TitleBarHeight != 50 {
		t.Fatalf("title bar: %q at height %d", opts.TitleBarStyle, opts.TitleBarHeight)
	}
	if opts.TrafficLightPosition == nil || *opts.TrafficLightPosition != (mygo.Point{X: 18, Y: 18}) {
		t.Fatalf("window controls: %#v", opts.TrafficLightPosition)
	}
	if opts.BackgroundColor != "#faf9f6" {
		t.Fatalf("background: %q", opts.BackgroundColor)
	}
	if opts.Page.DevTools != mygo.DevToolsDisabled {
		t.Fatal("the inspector stays off unless a window asks for it")
	}
}

func TestWindowOptionsWithoutInset(t *testing.T) {
	opts := windowOptions(Options{Title: "probe", Hidden: true})
	if opts.TitleBarStyle == mygo.TitleBarHiddenInset || opts.TrafficLightPosition != nil {
		t.Fatal("the title bar keeps its own controls")
	}
	if !opts.Hidden || opts.Title != "probe" {
		t.Fatalf("hidden window: %#v", opts)
	}
	if opts.Page.DevTools != mygo.DevToolsDisabled {
		t.Fatal("the inspector stays off")
	}
}

func TestWindowOptionsDevTools(t *testing.T) {
	if windowOptions(Options{DevTools: true}).Page.DevTools != mygo.DevToolsEnabled {
		t.Fatal("a window that asks for the inspector gets it")
	}
}
