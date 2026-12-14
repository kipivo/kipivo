package main

import (
	"log"
	"runtime"

	"github.com/egoist/mygo"
)

type Desktop struct{}

type BuildInfo struct {
	Version   string `json:"version"`
	Platform  string `json:"platform"`
	Arch      string `json:"arch"`
	GoVersion string `json:"goVersion"`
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

func main() {
	mygo.Bind(Desktop{})
	mygo.App.WhenReady(func() {
		mygo.NewWindow(mygo.WindowOptions{
			Title: "Kipivo Next",
			URL:   "/",
			Width: 1000, Height: 680,
			MinWidth: 480, MinHeight: 440,
			BackgroundColor: "light-dark(#faf9f7, #171615)",
			StateKey:        "main",
		})
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
