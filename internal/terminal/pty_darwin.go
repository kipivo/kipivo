package terminal

import (
	"os"
	"os/exec"
	"syscall"
	"time"

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

type platformShell struct{ cmd *exec.Cmd }

func (s *Tab) stop() {
	_ = s.pt.Close()
	select {
	case <-s.done:
	default:
		_ = s.cmd.Process.Signal(syscall.SIGHUP)
		select {
		case <-s.done:
		case <-time.After(400 * time.Millisecond):
			_ = s.cmd.Process.Kill()
			<-s.done
		}
	}
}

func (spec Spec) launch() (*Tab, error) {
	cmd := exec.Command(spec.Program, spec.Args...)
	cmd.Dir = spec.Dir
	cmd.Env = spec.Env
	pt, err := pty.StartWithSize(cmd, size(spec.Cols, spec.Rows))
	if err != nil {
		return nil, ErrFailed
	}
	// Use the Go poller so closing the master unblocks an idle read or a slow write.
	fd, err := syscall.Dup(int(pt.Fd()))
	if err == nil {
		syscall.CloseOnExec(fd)
		err = syscall.SetNonblock(fd, true)
	}
	_ = pt.Close()
	if err != nil {
		if fd >= 0 {
			_ = syscall.Close(fd)
		}
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, ErrFailed
	}
	file := os.NewFile(uintptr(fd), "pty")
	s := spec.newTab(file, file)
	s.cmd = cmd
	go s.read()
	go func() { _ = cmd.Wait(); close(s.done) }()
	return s, nil
}

func (s *Tab) resize(size *pty.Winsize) error {
	// Use SyscallConn instead of Fd so the master stays nonblocking.
	raw, err := s.pt.SyscallConn()
	if err != nil {
		return ErrFailed
	}
	var resizeErr error
	err = raw.Control(func(fd uintptr) {
		resizeErr = unix.IoctlSetWinsize(int(fd), unix.TIOCSWINSZ, &unix.Winsize{Col: size.Cols, Row: size.Rows})
	})
	if err != nil || resizeErr != nil {
		return ErrFailed
	}
	return nil
}
