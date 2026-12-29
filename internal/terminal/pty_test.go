//go:build darwin || windows

package terminal

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func testSpec(t *testing.T) Spec {
	t.Helper()
	spec := Spec{
		Program: "/bin/sh", Args: []string{"-i"}, Dir: t.TempDir(),
		Env: []string{"TERM=xterm-256color", "PS1=> "}, Cols: 100, Rows: 30,
	}
	if runtime.GOOS == "windows" {
		root := os.Getenv("SystemRoot")
		spec.Program = filepath.Join(root, "System32", "cmd.exe")
		spec.Args = []string{"/D"}
		spec.Env = []string{"ComSpec=" + spec.Program, "PROMPT=$G", "SystemRoot=" + root, "TEMP=" + spec.Dir, "TMP=" + spec.Dir}
	}
	return spec
}

func startTerminal(t *testing.T) (*Tab, string) {
	t.Helper()
	var manager Manager
	spec := testSpec(t)
	if err := manager.Start("term", spec); err != nil {
		t.Fatal(err)
	}
	s := manager.Get("term")
	if s == nil {
		t.Fatal("terminal was not registered")
	}
	t.Cleanup(func() {
		returned := make(chan struct{})
		go func() {
			if !manager.Close("term") || manager.Close("term") {
				t.Error("terminal was not detached exactly once")
			}
			s.close()
			close(returned)
		}()
		select {
		case <-returned:
		case <-time.After(8 * time.Second):
			t.Fatal("closing terminal blocked")
		}
		select {
		case <-s.done:
		default:
			t.Fatal("close returned before the shell exited")
		}
		if s.pt.Fd() != ^uintptr(0) || s.input.Fd() != ^uintptr(0) {
			t.Fatal("terminal pipe still open after close")
		}
	})
	if err := s.Resize(84, 26); err != nil {
		t.Fatal(err)
	}
	waitOutput(t, s, ">")
	return s, spec.Dir
}

func waitOutput(t *testing.T, s *Tab, marker string) []byte {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	var out bytes.Buffer
	// A headless ConPTY client must answer cursor and device probes.
	queries := []struct {
		request, reply string
		seen           int
	}{
		{"\x1b[6n", "\x1b[1;1R", 0},
		{"\x1b[c", "\x1b[?1;2c", 0},
		{"\x1b[0c", "\x1b[?1;2c", 0},
	}
	for {
		data, ended, err := s.Poll(ctx)
		if err != nil || (ended && marker != "") {
			t.Fatalf("waiting for %q (%d bytes, ended %t): %v", marker, out.Len(), ended, err)
		}
		if ended {
			return out.Bytes()
		}
		out.Write(data)
		for i := range queries {
			q := &queries[i]
			for count := bytes.Count(out.Bytes(), []byte(q.request)); q.seen < count; q.seen++ {
				if err := s.Write(q.reply); err != nil {
					t.Fatal(err)
				}
			}
		}
		if marker != "" && bytes.Contains(out.Bytes(), []byte(marker)) {
			return out.Bytes()
		}
	}
}

func TestTerminalRoundTrip(t *testing.T) {
	s, _ := startTerminal(t)
	command := "echo $((6172*2))\n"
	if runtime.GOOS == "windows" {
		command = "set /a 6172*2\r"
	}
	if err := s.Write(command); err != nil {
		t.Fatal(err)
	}
	waitOutput(t, s, "12344")
	// Leave the shell at its prompt. Closing the tab must terminate it.
}

func TestTerminalNaturalExit(t *testing.T) {
	s, _ := startTerminal(t)
	command := "echo $((6172*2))\nexit\n"
	if runtime.GOOS == "windows" {
		command = "set /a 6172*2\rexit\r"
	}
	if err := s.Write(command); err != nil {
		t.Fatal(err)
	}
	if output := waitOutput(t, s, ""); !bytes.Contains(output, []byte("12344")) {
		t.Fatal("lost output before shell exited")
	}
}

func TestTerminalCloseWithFullQueue(t *testing.T) {
	s, dir := startTerminal(t)
	var output bytes.Buffer
	for i := range 32768 {
		fmt.Fprintf(&output, "%d 0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ\r\n", i)
	}
	if err := os.WriteFile(filepath.Join(dir, "output.txt"), output.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	command := "exec /bin/cat output.txt\n"
	if runtime.GOOS == "windows" {
		command = "type output.txt\r"
	}
	if err := s.Write(command); err != nil {
		t.Fatal(err)
	}
	// Stop polling, as a client does when a tab is closed mid-command.
	deadline := time.After(8 * time.Second)
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for len(s.data) < cap(s.data) {
		select {
		case <-deadline:
			t.Fatalf("output queue never filled (%d/%d)", len(s.data), cap(s.data))
		case <-tick.C:
		}
	}
}

func TestManagerConcurrentAdmissionAndReset(t *testing.T) {
	var manager Manager
	t.Cleanup(manager.Reset)
	const attempts = 6
	type result struct {
		id  string
		err error
	}
	results := make(chan result, attempts)
	spec := testSpec(t)
	inherited := spec
	inherited.Env = nil
	if err := manager.Start("inherited", inherited); err != ErrFailed {
		t.Fatalf("launch without an explicit environment: %v", err)
	}
	for i := range attempts {
		go func() {
			id := fmt.Sprintf("tab-%d", i)
			results <- result{id, manager.Start(id, spec)}
		}()
	}
	var ids []string
	for range attempts {
		r := <-results
		switch r.err {
		case nil:
			ids = append(ids, r.id)
		case ErrLimit:
		default:
			t.Errorf("start: %v", r.err)
		}
	}
	if len(ids) != 4 || !manager.Full() {
		t.Fatalf("expected four admitted tabs, got %d", len(ids))
	}
	for _, id := range ids {
		waitOutput(t, manager.Get(id), ">")
	}
	manager.Reset()
	for _, id := range ids {
		if manager.Get(id) != nil || manager.Close(id) {
			t.Fatal("reset retained a terminal handle")
		}
	}
	if manager.Full() {
		t.Fatal("reset did not release capacity")
	}
}
