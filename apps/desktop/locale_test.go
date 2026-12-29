package main

import (
	"context"
	"errors"
	"strings"
	"testing"

	"kipivo/internal/window"
)

type localeDialogs struct {
	window.Dialogs
	title, detail, accept, cancel string
	calls                         int
	err                           error
}

func (d *localeDialogs) Open(_ context.Context, _ bool, title string) (string, error) {
	d.title = title
	return "", d.err
}
func (d *localeDialogs) Ask(_ context.Context, title, detail, accept, cancel string) (bool, error) {
	d.calls++
	d.title, d.detail, d.accept, d.cancel = title, detail, accept, cancel
	return true, d.err
}

func TestLocalizedNativeDialogs(t *testing.T) {
	original := native
	d := &localeDialogs{}
	native = d
	t.Cleanup(func() { native = original })
	for _, tc := range []struct {
		locale string
		folder bool
		want   string
	}{
		{"zh-CN", true, "打开项目文件夹"}, {"zh-CN", false, "选择受信任的可执行文件"},
		{"en", true, "Open a project folder"}, {"en", false, "Choose a trusted executable"},
	} {
		if _, err := pick(t.Context(), tc.folder, tc.locale); err != nil || d.title != tc.want {
			t.Fatalf("picker %q: %v", d.title, err)
		}
	}
	const extra = "tool --option=%s %d {extra}\nfixture"
	const folder = "/test/{extra}/%q"
	withDetails := strings.Fields("task routine task-worktree task-remove task-forget-copy cli shell apply browser external acp-permission acp-write acp-shell import-history move-tasks")
	simple := strings.Fields("merge signin signout codex-write pi-write history forget reopen switch write reset-settings clear-tasks")
	for _, locale := range []string{"en", "zh-CN"} {
		cancel := "Cancel"
		if locale == "zh-CN" {
			cancel = "取消"
		}
		for i, kind := range append(withDetails, simple...) {
			if !confirm(t.Context(), kind, locale, folder, extra) || d.cancel != cancel || d.title == "" || d.accept == "" || !strings.HasSuffix(d.detail, "\n\n"+folder) {
				t.Fatalf("missing confirmation %s/%s", locale, kind)
			}
			if strings.Contains(d.detail, extra) != (i < len(withDetails)) || strings.Contains(d.detail, "%!") {
				t.Fatalf("wrong dynamic content %s/%s", locale, kind)
			}
		}
	}
	calls := d.calls
	ctx, stop := context.WithCancel(t.Context())
	stop()
	if confirm(t.Context(), "unknown", "zh-CN", folder, extra) || confirm(ctx, "write", "en", folder, extra) || d.calls != calls {
		t.Fatal("unexpected confirmation")
	}
	d.err = errors.New("unavailable")
	if confirm(t.Context(), "write", "en", folder, extra) {
		t.Fatal("native failure was treated as approval")
	}
}

func TestTrayUsesCurrentSystemOrExplicitLocale(t *testing.T) {
	preferred := func() []string { return []string{"zh-Hant-TW", "en-GB"} }
	if trayLocale("system", preferred) != "zh-CN" || trayLocale("en", nil) != "en" || trayLocale("zh-CN", nil) != "zh-CN" || trayLocale("", func() []string { return nil }) != "en" {
		t.Fatal("tray language selection")
	}
	for _, tc := range []struct{ locale, show, quit string }{{"en", "Show Kipivo", "Quit Kipivo"}, {"zh-CN", "显示 Kipivo", "退出 Kipivo"}} {
		shown := false
		menu := trayMenu(tc.locale, func() { shown = true })
		if len(menu) != 3 || menu[0].Label != tc.show || menu[0].OnClick == nil || !menu[1].Separator || menu[2].Label != tc.quit || !menu[2].Quit {
			t.Fatal("incorrect tray actions")
		}
		menu[0].OnClick()
		if !shown {
			t.Fatal("tray open action lost")
		}
	}
}
