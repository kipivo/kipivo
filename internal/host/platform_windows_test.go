package host

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWindowsProfile(t *testing.T) {
	profile := filepath.Join(t.TempDir(), ".kipivo", "desktop")
	if err := ensureProfile(profile); err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(profile, "test.json")
	if err := atomicFile(name, []byte("hello")); err != nil {
		t.Fatal(err)
	}
	if data, err := loadPrivate(name, 10); err != nil || string(data) != "hello" {
		t.Fatalf("private read: %v", err)
	}
	if err := os.Link(name, name+".alias"); err != nil {
		t.Fatal(err)
	}
	if _, err := loadPrivate(name, 10); err == nil {
		t.Fatal("accepted a hard link")
	}
	path := filepath.Join(profile, "test.lock")
	release, err := fileLock(path, false)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if _, err := fileLock(path, false); !errors.Is(err, errBusy) {
		t.Fatalf("lock conflict: %v", err)
	}
	if sandboxAvailable {
		t.Fatal("must not offer unsandboxed ACP commands")
	}
}

func startWindowsTerminal(t *testing.T) (*shell, string) {
	t.Helper()
	spec := shellSpec{dir: t.TempDir(), program: defaultShell(), size: TerminalRequest{Cols: 100, Rows: 30}.size()}
	s, err := spec.launch()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		returned := make(chan struct{})
		go func() {
			s.close()
			s.close()
			close(returned)
		}()
		select {
		case <-returned:
		case <-time.After(8 * time.Second):
			t.Fatal("closing ConPTY blocked")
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
	if err := s.resize(TerminalRequest{Cols: 84, Rows: 26}.size()); err != nil {
		t.Fatal(err)
	}
	waitWindowsOutput(t, s, ">")
	return s, spec.dir
}

func waitWindowsOutput(t *testing.T, s *shell, marker string) []byte {
	t.Helper()
	return waitTerminalOutput(t, s.poll, s.write, marker)
}

func TestWindowsTerminal(t *testing.T) {
	s, _ := startWindowsTerminal(t)
	if err := s.write("set /a 6172*2\r"); err != nil {
		t.Fatal(err)
	}
	waitWindowsOutput(t, s, "12344")
	// Leave cmd.exe at its prompt. Closing the tab must terminate it.
}

func TestWindowsTerminalNaturalExit(t *testing.T) {
	s, _ := startWindowsTerminal(t)
	if err := s.write("set /a 6172*2\rexit\r"); err != nil {
		t.Fatal(err)
	}
	if output := waitWindowsOutput(t, s, ""); !bytes.Contains(output, []byte("12344")) {
		t.Fatal("lost output before cmd.exe exited")
	}
}

func TestWindowsTerminalCloseWithFullQueue(t *testing.T) {
	s, dir := startWindowsTerminal(t)
	var output bytes.Buffer
	for i := range 32768 {
		fmt.Fprintf(&output, "%d 0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ\r\n", i)
	}
	if err := os.WriteFile(filepath.Join(dir, "output.txt"), output.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.write("type output.txt\r"); err != nil {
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
