package terminal

import (
	"io"
	"os"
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

func dimensions(size *pty.Winsize) windows.Coord {
	return windows.Coord{X: int16(size.Cols), Y: int16(size.Rows)}
}

func (spec Spec) launch() (*Tab, error) {
	in, writer, err := os.Pipe()
	if err != nil {
		return nil, ErrFailed
	}
	defer in.Close()
	reader, out, err := os.Pipe()
	if err != nil {
		writer.Close()
		return nil, ErrFailed
	}
	defer out.Close()
	var console windows.Handle
	if err := windows.CreatePseudoConsole(dimensions(size(spec.Cols, spec.Rows)), windows.Handle(in.Fd()), windows.Handle(out.Fd()), 0, &console); err != nil {
		writer.Close()
		reader.Close()
		return nil, ErrFailed
	}
	proc, err := spec.startConsoleProcess(console)
	if err != nil {
		writer.Close()
		reader.Close()
		windows.ClosePseudoConsole(console)
		return nil, ErrFailed
	}
	s := spec.newTab(reader, writer)
	s.console = console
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

func (s *Tab) readConsole(done chan<- struct{}) {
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

func (spec Spec) startConsoleProcess(console windows.Handle) (windows.Handle, error) {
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
	program, err := windows.UTF16PtrFromString(spec.Program)
	if err != nil {
		return 0, err
	}
	args := append([]string{spec.Program}, spec.Args...)
	line, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(args))
	if err != nil {
		return 0, err
	}
	cwd, err := windows.UTF16PtrFromString(spec.Dir)
	if err != nil {
		return 0, err
	}
	env := utf16.Encode([]rune(strings.Join(spec.Env, "\x00") + "\x00\x00"))
	var pi windows.ProcessInformation
	if err := windows.CreateProcess(program, line, nil, nil, false, windows.EXTENDED_STARTUPINFO_PRESENT|windows.CREATE_UNICODE_ENVIRONMENT, &env[0], cwd, &startup.StartupInfo, &pi); err != nil {
		return 0, err
	}
	windows.CloseHandle(pi.Thread)
	return pi.Process, nil
}

func (s *Tab) resize(size *pty.Winsize) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.console == 0 || windows.ResizePseudoConsole(s.console, dimensions(size)) != nil {
		return ErrFailed
	}
	return nil
}

func (s *Tab) closeConsole() {
	s.mu.Lock()
	h := s.console
	s.console = 0
	s.mu.Unlock()
	if h != 0 {
		windows.ClosePseudoConsole(h)
	}
}

func (s *Tab) stop() {
	// Closing a pipe first can wait for synchronous I/O that needs the
	// console to disconnect. Let the reader own the output handle.
	s.closeConsole()
	s.input.Close()
	<-s.done
}
