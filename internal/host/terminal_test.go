package host

import (
	"bytes"
	"context"
	"encoding/base64"
	"runtime"
	"testing"
	"time"
)

// An empty marker reads through the shell's natural exit.
func waitTerminalOutput(t *testing.T, poll func(context.Context) (TerminalReply, error), write func(string) error, marker string) []byte {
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
		reply, err := poll(ctx)
		if err != nil || (reply.Ended && marker != "") {
			t.Fatalf("terminal failed waiting for %q (%d bytes, ended %t): %v", marker, output.Len(), reply.Ended, err)
		}
		if reply.Ended {
			return output.Bytes()
		}
		data, err := base64.StdEncoding.DecodeString(reply.Data)
		if err != nil {
			t.Fatal(err)
		}
		output.Write(data)
		for i := range queries {
			q := &queries[i]
			for count := bytes.Count(output.Bytes(), []byte(q.request)); q.seen < count; q.seen++ {
				if err := write(q.reply); err != nil {
					t.Fatal(err)
				}
			}
		}
		if marker != "" && bytes.Contains(output.Bytes(), []byte(marker)) {
			return output.Bytes()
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
	poll := func(ctx context.Context) (TerminalReply, error) {
		return h.Terminal(ctx, TerminalRequest{Action: "read", ID: tab.ID})
	}
	write := func(data string) error {
		_, err := h.Terminal(t.Context(), TerminalRequest{Action: "write", ID: tab.ID, Data: data})
		return err
	}
	return func() {
		command := "echo $((6172*2))\n"
		if runtime.GOOS == "windows" {
			waitTerminalOutput(t, poll, write, ">")
			command = "set /a 6172*2\r"
		}
		if err := write(command); err != nil {
			t.Fatal(err)
		}
		waitTerminalOutput(t, poll, write, "12344")
		if _, err := h.Terminal(t.Context(), TerminalRequest{Action: "close", ID: tab.ID}); err != nil {
			t.Fatal(err)
		}
	}
}
