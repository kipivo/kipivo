package main

import (
	"runtime"
	"testing"

	"github.com/egoist/mygo"
)

func TestDesktopInfo(t *testing.T) {
	mygo.App.SetVersion("1.2.3")
	t.Cleanup(func() { mygo.App.SetVersion("") })
	got := (Desktop{}).Info()
	if got.Version != "1.2.3" || got.Platform != runtime.GOOS || got.Arch != runtime.GOARCH || got.GoVersion != runtime.Version() {
		t.Fatalf("unexpected desktop metadata: %+v", got)
	}
}
