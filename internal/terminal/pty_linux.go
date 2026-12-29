package terminal

import "github.com/creack/pty"

// Linux only runs the command-line client. It uses the caller's terminal,
// never the embedded desktop shell or a new interactive subprocess.
type platformShell struct{}

func (Spec) launch() (*Tab, error)     { return nil, ErrFailed }
func (*Tab) stop()                     {}
func (*Tab) resize(*pty.Winsize) error { return ErrFailed }
