package main

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"kipivo/internal/host"
)

func TestLocalShells(t *testing.T) {
	r, dir := fixtureRuntime(t)
	t.Setenv("SHELL", "/bin/sh")
	t.Setenv("HOME", t.TempDir())
	denied, initial := testHost(t, r, dir, false)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	open := host.TerminalRequest{Action: "open", Cols: 80, Rows: 24, Revision: initial.Revision}
	if _, err := denied.Terminal(ctx, open); err == nil {
		t.Fatal("started without consent")
	}
	h, s := testHost(t, r, dir, true)
	open.Revision = s.Revision
	first, err := h.Terminal(ctx, open)
	check(t, err)
	second, err := h.Terminal(ctx, open)
	check(t, err)
	if first.ID == second.ID || first.ID == "" {
		t.Fatal("terminal handles")
	}
	request := func(id, action, data string) host.TerminalReply {
		t.Helper()
		v, err := h.Terminal(ctx, host.TerminalRequest{ID: id, Action: action, Data: data, Cols: 91, Rows: 27})
		check(t, err)
		return v
	}
	until := func(id, marker string) string {
		t.Helper()
		var output strings.Builder
		for ctx.Err() == nil {
			b := request(id, "read", "")
			data, err := base64.StdEncoding.DecodeString(b.Data)
			check(t, err)
			output.Write(data)
			if strings.Contains(output.String(), marker) {
				return output.String()
			}
			if b.Ended {
				break
			}
		}
		t.Fatal("shell did not print expected marker")
		return ""
	}
	request(first.ID, "resize", "")
	request(first.ID, "write", "pwd; stty size; printf 'a%sb\\n' OK\r")
	path, _ := filepath.EvalSymlinks(dir)
	got := until(first.ID, "aOKb")
	if !strings.Contains(got, path) || !strings.Contains(got, "27 91") {
		t.Fatal("incorrect project or dimensions")
	}
	request(first.ID, "write", "printf 'x%sy\\n' busy; sleep 8\r")
	until(first.ID, "xbusyy")
	time.Sleep(60 * time.Millisecond)
	request(first.ID, "write", "\x03")
	request(first.ID, "write", "printf 'a%sb\\n' done\r")
	until(first.ID, "adoneb")
	request(first.ID, "close", "")
	if _, err := h.Terminal(ctx, host.TerminalRequest{ID: first.ID, Action: "write", Data: "ignored"}); err == nil {
		t.Fatal("closed handle accepted")
	}
	request(second.ID, "write", "printf 'se%snd\\n' co; exit\r")
	until(second.ID, "second")
	for !request(second.ID, "read", "").Ended {
	}
	request(second.ID, "close", "")
	for i := 0; i < 4; i++ {
		_, err = h.Terminal(ctx, open)
		check(t, err)
	}
	if _, err = h.Terminal(ctx, open); err == nil || errors.Is(err, os.ErrClosed) {
		t.Fatal("limit")
	}
	h.Close()
	if ctx.Err() != nil {
		t.Fatal("shell shutdown blocked")
	}
}
