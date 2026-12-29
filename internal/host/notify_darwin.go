//go:build darwin

package host

import (
	"context"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// notifyDesktop posts a native macOS user notification without shell interpolation.
// Never pass secrets, raw file paths, or full prompts.
func notifyDesktop(title, body string) {
	if testing.Testing() {
		return
	}
	title = strings.TrimSpace(title)
	body = strings.TrimSpace(body)
	if title == "" || body == "" {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "/usr/bin/osascript",
			"-e", "on run argv",
			"-e", "display notification (item 2 of argv) with title (item 1 of argv)",
			"-e", "end run",
			"--", title, body,
		)
		_ = cmd.Run()
	}()
}
