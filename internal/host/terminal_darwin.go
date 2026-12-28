package host

import (
	"github.com/creack/pty"
	"golang.org/x/sys/unix"
	"os"
	"os/exec"
	"syscall"
	"time"
)

type platformShell struct{ cmd *exec.Cmd }

func defaultShell() string {
	switch p := os.Getenv("SHELL"); p {
	case "/bin/bash", "/bin/zsh", "/bin/sh":
		return p
	}
	return "/bin/zsh"
}

func availableShells() []ShellOption {
	options := []ShellOption{{ID: "", Label: "System default"}}
	for _, candidate := range []ShellOption{
		{ID: "/bin/zsh", Label: "Zsh (/bin/zsh)"},
		{ID: "/bin/bash", Label: "Bash (/bin/bash)"},
		{ID: "/bin/sh", Label: "POSIX sh (/bin/sh)"},
	} {
		if info, err := os.Stat(candidate.ID); err == nil && !info.IsDir() {
			options = append(options, candidate)
		}
	}
	return options
}

func resolveShell(choice string) string {
	switch choice {
	case "/bin/zsh", "/bin/bash", "/bin/sh":
		if info, err := os.Stat(choice); err == nil && !info.IsDir() {
			return choice
		}
	}
	return defaultShell()
}
func (s *shell) stop() {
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
func (spec shellSpec) command() *exec.Cmd {
	program, dir := spec.program, spec.dir
	cmd := exec.Command(program, "-i")
	cmd.Dir = dir
	cmd.Env = []string{"SHELL=" + program, "TERM=xterm-256color", "COLORTERM=truecolor", "TERM_PROGRAM=Kipivo", "LANG=en_US.UTF-8"}
	for _, name := range []string{"HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "SSH_AUTH_SOCK"} {
		if value, ok := os.LookupEnv(name); ok {
			cmd.Env = append(cmd.Env, name+"="+value)
		}
	}
	return cmd
}

func (spec shellSpec) launch() (*shell, error) {
	cmd := spec.command()
	pt, err := pty.StartWithSize(cmd, spec.size)
	if err != nil {
		return nil, errTerminal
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
		return nil, errTerminal
	}
	s := &shell{pt: os.NewFile(uintptr(fd), "pty"), platformShell: platformShell{cmd: cmd}, scratch: spec.scratch, data: make(chan []byte, 32), closed: make(chan struct{}), done: make(chan struct{})}
	s.input = s.pt
	go s.read()
	go func() { _ = cmd.Wait(); close(s.done) }()
	return s, nil
}

func (s *shell) resize(size *pty.Winsize) error {
	// Use SyscallConn instead of Fd so the master stays nonblocking.
	raw, err := s.pt.SyscallConn()
	if err != nil {
		return errTerminal
	}
	var resizeErr error
	err = raw.Control(func(fd uintptr) {
		resizeErr = unix.IoctlSetWinsize(int(fd), unix.TIOCSWINSZ, &unix.Winsize{Col: size.Cols, Row: size.Rows})
	})
	if err != nil || resizeErr != nil {
		return errTerminal
	}
	return nil
}
