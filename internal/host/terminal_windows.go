package host

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf16"
	"unsafe"

	"github.com/creack/pty"
	"golang.org/x/sys/windows"
)

type platformShell struct {
	mu      sync.Mutex
	console windows.Handle
}

func defaultShell() string {
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "cmd.exe")
}

func windowsPowerShellPath() string {
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return ""
	}
	path := filepath.Join(dir, "WindowsPowerShell", "v1.0", "powershell.exe")
	if info, err := os.Stat(path); err == nil && !info.IsDir() {
		return path
	}
	return ""
}

func pwshPath() string {
	root := os.Getenv("ProgramFiles")
	if root == "" {
		return ""
	}
	path := filepath.Join(root, "PowerShell", "7", "pwsh.exe")
	if info, err := os.Stat(path); err == nil && !info.IsDir() {
		return path
	}
	return ""
}

func availableShells() []ShellOption {
	options := []ShellOption{
		{ID: "", Label: "System default"},
		{ID: "cmd", Label: "Command Prompt (cmd.exe)"},
	}
	if windowsPowerShellPath() != "" {
		options = append(options, ShellOption{ID: "powershell", Label: "Windows PowerShell"})
	}
	if pwshPath() != "" {
		options = append(options, ShellOption{ID: "pwsh", Label: "PowerShell 7 (pwsh)"})
	}
	return options
}

func resolveShell(choice string) string {
	switch choice {
	case "powershell":
		if path := windowsPowerShellPath(); path != "" {
			return path
		}
	case "pwsh":
		if path := pwshPath(); path != "" {
			return path
		}
	}
	return defaultShell()
}

func dimensions(size *pty.Winsize) windows.Coord {
	return windows.Coord{X: int16(size.Cols), Y: int16(size.Rows)}
}

func (spec shellSpec) launch() (*shell, error) {
	in, writer, err := os.Pipe()
	if err != nil {
		return nil, errTerminal
	}
	defer in.Close()
	reader, out, err := os.Pipe()
	if err != nil {
		writer.Close()
		return nil, errTerminal
	}
	defer out.Close()
	var console windows.Handle
	if err := windows.CreatePseudoConsole(dimensions(spec.size), windows.Handle(in.Fd()), windows.Handle(out.Fd()), 0, &console); err != nil {
		writer.Close()
		reader.Close()
		return nil, errTerminal
	}
	proc, err := spec.startConsoleProcess(console)
	if err != nil {
		writer.Close()
		reader.Close()
		windows.ClosePseudoConsole(console)
		return nil, errTerminal
	}
	s := &shell{pt: reader, input: writer, platformShell: platformShell{console: console}, scratch: spec.scratch, data: make(chan []byte, 32), closed: make(chan struct{}), done: make(chan struct{})}
	readDone := make(chan struct{})
	go s.readConsole(readDone)
	go func() {
		_, _ = windows.WaitForSingleObject(proc, windows.INFINITE)
		windows.CloseHandle(proc)
		s.closeConsole()
		<-readDone
		close(s.done)
	}()
	return s, nil
}

func (s *shell) readConsole(done chan<- struct{}) {
	defer close(done)
	defer s.pt.Close()
	s.read()
	select {
	case <-s.closed:
		// A closed tab no longer consumes the queue. ConPTY can still write
		// shutdown output, even while ClosePseudoConsole waits for it to drain.
		_, _ = io.Copy(io.Discard, s.pt)
	default:
	}
}

func (spec shellSpec) startConsoleProcess(console windows.Handle) (windows.Handle, error) {
	attrs, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		return 0, err
	}
	defer attrs.Delete()
	// This attribute takes the opaque HPCON value itself, not a pointer to it.
	if err := attrs.Update(windows.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, *(*unsafe.Pointer)(unsafe.Pointer(&console)), unsafe.Sizeof(console)); err != nil {
		return 0, err
	}
	var startup windows.StartupInfoEx
	startup.Cb = uint32(unsafe.Sizeof(startup))
	// Explicit null standard handles keep redirected parent streams out of ConPTY.
	// See https://github.com/microsoft/terminal/issues/11276.
	startup.Flags = windows.STARTF_USESTDHANDLES
	startup.ProcThreadAttributeList = attrs.List()
	if !filepath.IsAbs(spec.program) {
		return 0, errTerminal
	}
	program, err := windows.UTF16PtrFromString(spec.program)
	if err != nil {
		return 0, err
	}
	// Disable registry AutoRun commands for cmd.exe or suppress banners for PowerShell.
	args := []string{spec.program, "/D"}
	base := strings.ToLower(filepath.Base(spec.program))
	if base == "powershell.exe" || base == "pwsh.exe" {
		args = []string{spec.program, "-NoLogo"}
	}
	line, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(args))
	if err != nil {
		return 0, err
	}
	cwd, err := windows.UTF16PtrFromString(spec.dir)
	if err != nil {
		return 0, err
	}
	var entries []string
	for _, key := range []string{"APPDATA", "ComSpec", "LOCALAPPDATA", "PATH", "PATHEXT", "SystemRoot", "TEMP", "TMP", "USERNAME", "USERPROFILE", "WINDIR"} {
		if v, ok := os.LookupEnv(key); ok {
			entries = append(entries, key+"="+v)
		}
	}
	env := utf16.Encode([]rune(strings.Join(entries, "\x00") + "\x00\x00"))
	var pi windows.ProcessInformation
	if err := windows.CreateProcess(program, line, nil, nil, false, windows.EXTENDED_STARTUPINFO_PRESENT|windows.CREATE_UNICODE_ENVIRONMENT, &env[0], cwd, &startup.StartupInfo, &pi); err != nil {
		return 0, err
	}
	windows.CloseHandle(pi.Thread)
	return pi.Process, nil
}

func (s *shell) resize(size *pty.Winsize) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.console == 0 || windows.ResizePseudoConsole(s.console, dimensions(size)) != nil {
		return errTerminal
	}
	return nil
}

func (s *shell) closeConsole() {
	s.mu.Lock()
	h := s.console
	s.console = 0
	s.mu.Unlock()
	if h != 0 {
		windows.ClosePseudoConsole(h)
	}
}

func (s *shell) stop() {
	// Closing a pipe first can wait for synchronous I/O that needs the
	// console to disconnect. Let the reader own the output handle.
	s.closeConsole()
	s.input.Close()
	<-s.done
}
