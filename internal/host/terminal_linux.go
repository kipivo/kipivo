package host

import "github.com/creack/pty"

// Linux only runs the command-line client. It uses the caller's terminal,
// never the embedded desktop shell or a new interactive subprocess.
type platformShell struct{}

func availableShells() []ShellOption      { return []ShellOption{} }
func resolveShell(string) string          { return "" }
func (shellSpec) launch() (*shell, error) { return nil, errTerminal }
func (*shell) stop()                      {}
func (*shell) resize(*pty.Winsize) error  { return errTerminal }
