package host

import (
	"bytes"
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
	"time"
)

func writeTerminal(t *testing.T, h *Host, id, data string) {
	t.Helper()
	if _, err := h.Terminal(t.Context(), TerminalRequest{Action: "write", ID: id, Data: data}); err != nil {
		t.Fatal(err)
	}
}

func waitTerminalOutput(t *testing.T, h *Host, id, marker string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	var output bytes.Buffer
	// Act like xterm. A headless client must answer terminal probes before
	// the first command.
	queries := []struct {
		request, reply string
		seen           int
	}{
		{"\x1b[6n", "\x1b[1;1R", 0},
		{"\x1b[c", "\x1b[?1;2c", 0},
		{"\x1b[0c", "\x1b[?1;2c", 0},
	}
	for {
		reply, err := h.Terminal(ctx, TerminalRequest{Action: "read", ID: id})
		if err != nil || reply.Ended {
			t.Fatalf("terminal failed waiting for %q (%d bytes, ended %t): %v", marker, output.Len(), reply.Ended, err)
		}
		data, err := base64.StdEncoding.DecodeString(reply.Data)
		if err != nil {
			t.Fatal(err)
		}
		output.Write(data)
		for i := range queries {
			q := &queries[i]
			for count := bytes.Count(output.Bytes(), []byte(q.request)); q.seen < count; q.seen++ {
				writeTerminal(t, h, id, q.reply)
			}
		}
		if bytes.Contains(output.Bytes(), []byte(marker)) {
			return
		}
	}
}

// Open before the model starts, then exercise the same tab while its first
// request is blocked. The expected answer must not appear in the echoed input.
func openTurnTerminal(t *testing.T, h *Host, revision int) func() {
	t.Helper()
	if runtime.GOOS == "darwin" {
		t.Setenv("SHELL", "/bin/sh")
	}
	tab, err := h.Terminal(t.Context(), TerminalRequest{
		Action: "open", Revision: revision, Locale: "en", Cols: 80, Rows: 24,
	})
	if runtime.GOOS == "linux" {
		// Linux is CLI-only. Keep checking the model and ACP lifecycle below.
		if err != errTerminal || tab.ID != "" {
			t.Fatal("desktop PTY must stay unavailable on Linux")
		}
		return func() {}
	}
	if err != nil || tab.ID == "" {
		t.Fatalf("open desktop PTY: %v", err)
	}
	return func() {
		command := "echo $((6172*2))\n"
		if runtime.GOOS == "windows" {
			waitTerminalOutput(t, h, tab.ID, ">")
			command = "set /a 6172*2\r"
		}
		writeTerminal(t, h, tab.ID, command)
		waitTerminalOutput(t, h, tab.ID, "12344")
		if _, err := h.Terminal(t.Context(), TerminalRequest{Action: "close", ID: tab.ID}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTerminalShellEnvironment(t *testing.T) {
	if runtime.GOOS == "linux" {
		t.Skip("no desktop PTY on Linux")
	}
	t.Setenv("KIPIVO_PRIVATE_FIXTURE", "private")
	t.Setenv("PATH", "fixture-path")
	_, env := shellCommand(resolveShell(""))
	if !slices.Contains(env, "PATH=fixture-path") || slices.Contains(env, "KIPIVO_PRIVATE_FIXTURE=private") {
		t.Fatal("shell environment did not respect the host allowlist")
	}
}

func TestTerminalRechecksConsent(t *testing.T) {
	for _, action := range []string{"cancel", "replace"} {
		t.Run(action, func(t *testing.T) {
			h := reviewHost(t)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			h.dialogs.Confirm = func(_ context.Context, kind, _, dir, _ string) bool {
				if kind != "shell" || dir != h.space.folder.path {
					t.Fatal("unexpected shell confirmation")
				}
				if action == "cancel" {
					cancel()
				} else {
					if err := os.Rename(dir, dir+".old"); err != nil {
						t.Fatal(err)
					}
					if err := os.Mkdir(dir, 0700); err != nil {
						t.Fatal(err)
					}
				}
				return true
			}
			tab, err := h.Terminal(ctx, TerminalRequest{Action: "open", Revision: h.space.version})
			if err != errGone || tab.ID != "" {
				t.Fatalf("stale shell confirmation: %v", err)
			}
		})
	}
}

func TestTerminalClearsScratchOnClose(t *testing.T) {
	if runtime.GOOS == "linux" {
		t.Skip("no desktop PTY on Linux")
	}
	root := t.TempDir()
	for _, key := range []string{"TMPDIR", "TEMP", "TMP"} {
		t.Setenv(key, root)
	}
	for _, keepFile := range []bool{false, true} {
		h := reviewHost(t)
		h.space.folder = identity{}
		if runtime.GOOS == "darwin" {
			h.space.settings.TerminalShell = "/bin/sh"
		}
		var scratch string
		h.dialogs.Confirm = func(_ context.Context, _, _, dir, _ string) bool {
			scratch = dir
			return true
		}
		tab, err := h.Terminal(t.Context(), TerminalRequest{Action: "open", Revision: h.space.version, Cols: 80, Rows: 24})
		if err != nil || tab.ID == "" || scratch == "" {
			t.Fatalf("open scratch terminal: %v", err)
		}
		if runtime.GOOS == "windows" {
			waitTerminalOutput(t, h, tab.ID, ">")
		}
		file := filepath.Join(scratch, "keep.txt")
		if keepFile {
			if err := os.WriteFile(file, []byte("preserved"), 0600); err != nil {
				t.Fatal(err)
			}
		}
		h.Close()
		if _, err := h.Terminal(t.Context(), TerminalRequest{Action: "close", ID: tab.ID}); err != errGone {
			t.Fatalf("reset kept a valid tab: %v", err)
		}
		if keepFile {
			if data, err := os.ReadFile(file); err != nil || string(data) != "preserved" {
				t.Fatal("reset lost a file created in the scratch directory")
			}
		} else if _, err := os.Stat(scratch); !os.IsNotExist(err) {
			t.Fatalf("empty scratch directory survived reset: %v", err)
		}
	}
}
