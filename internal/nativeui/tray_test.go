package nativeui

import (
	"bytes"
	"image/png"
	"runtime"
	"testing"

	mgui "github.com/egoist/mygo/ui"
)

func TestNativeIcons(t *testing.T) {
	raw, template := TrayIcon()
	want := trayIcon
	if runtime.GOOS == "darwin" {
		want = trayTemplate
	}
	if template != (runtime.GOOS == "darwin") || !bytes.Equal(raw, want) {
		t.Fatal("wrong system tray image for this platform")
	}
	for _, tc := range []struct {
		name string
		data []byte
		side int
		mask bool
	}{
		{"app", AppIcon(), 256, false},
		{"tray", trayIcon, 32, false},
		{"template", trayTemplate, 32, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			img, err := png.Decode(bytes.NewReader(tc.data))
			if err != nil {
				t.Fatal(err)
			}
			if b := img.Bounds(); b.Dx() != tc.side || b.Dy() != tc.side {
				t.Fatalf("unexpected dimensions: %v", b)
			}
			var dark, orange, transparent int
			for y := range tc.side {
				for x := range tc.side {
					r, g, b, a := img.At(x, y).RGBA()
					switch {
					case a == 0:
						transparent++
					case tc.mask && r|g|b != 0:
						t.Fatal("menu bar template must be black on transparent")
					case a > 0x8000 && r < 0x4000 && g < 0x4000 && b < 0x4000:
						dark++
					case r > 0xc000 && g < 0x8000 && b < 0x4000:
						orange++
					}
				}
			}
			if dark < 40 || transparent == 0 || (tc.mask && transparent < tc.side*tc.side/2) || (!tc.mask && orange < 20) {
				t.Fatalf("expected a visible mark, got dark=%d orange=%d transparent=%d", dark, orange, transparent)
			}
		})
	}
}

func TestTrayViewRendersStatusAndHandlesActions(t *testing.T) {
	shown := 0
	hidden := 0
	synced := 0
	quit := 0

	model := NewTrayModel(TraySnapshot{
		Locale:        "en",
		Project:       "kipivo",
		Model:         "GPT-5",
		AccountName:   "Ada",
		AccountStatus: "signedIn",
		AllowWrite:    false,
		TasksRunning:  true,
		TasksQueued:   1,
		TasksTotal:    3,
		SyncStatus:    "synced",
		WindowVisible: true,
	}, TrayActions{
		ShowWindow:   func() { shown++ },
		HideWindow:   func() { hidden++ },
		SyncSettings: func() { synced++ },
		Refresh: func() TraySnapshot {
			return TraySnapshot{
				Locale:        "zh-CN",
				Project:       "kipivo",
				Model:         "GPT-5",
				AccountName:   "Ada",
				AccountStatus: "signedIn",
				AllowWrite:    true,
				TasksRunning:  false,
				TasksPaused:   true,
				TasksQueued:   0,
				TasksTotal:    3,
				SyncStatus:    "synced",
				WindowVisible: false,
			}
		},
		Quit: func() { quit++ },
	})

	tester := mgui.NewTester(model.View, 300, 290)
	defer tester.Close()

	if !tester.HasText("Kipivo") || !tester.HasText("kipivo") || !tester.HasText("GPT-5") || !tester.HasText("Read-only") || !tester.HasText("Running (1/3)") || !tester.HasText("Preferences synced") {
		t.Fatalf("missing expected English tray status texts: %v", tester.Texts())
	}

	if err := tester.Click("Hide window"); err != nil {
		t.Fatalf("Click Hide window failed: %v", err)
	}
	if hidden != 1 || !tester.HasText("Show window") {
		t.Fatalf("expected window hidden and button toggled, hidden=%d texts=%v", hidden, tester.Texts())
	}

	if err := tester.Click("Show window"); err != nil {
		t.Fatalf("Click Show window failed: %v", err)
	}
	if shown != 1 {
		t.Fatalf("expected shown=1, got %d", shown)
	}

	if err := tester.Click("Sync"); err != nil {
		t.Fatalf("Click Sync failed: %v", err)
	}
	if synced != 1 || !tester.HasText("Preference sync requested.") {
		t.Fatalf("expected sync callback invoked, synced=%d texts=%v", synced, tester.Texts())
	}

	if err := tester.Click("Refresh"); err != nil {
		t.Fatalf("Click Refresh failed: %v", err)
	}
	if !tester.HasText("显示主窗口") || !tester.HasText("允许写入") || !tester.HasText("已暂停 (0/3)") {
		t.Fatalf("expected refreshed Chinese status texts, got %v", tester.Texts())
	}

	if err := tester.Click("退出"); err != nil {
		t.Fatalf("Click Quit failed: %v", err)
	}
	if quit != 1 {
		t.Fatalf("expected quit=1, got %d", quit)
	}

	if untracked := tester.Untracked(); len(untracked) > 0 {
		t.Fatalf("unexpected untracked signal reads in tray view: %v", untracked)
	}
}
