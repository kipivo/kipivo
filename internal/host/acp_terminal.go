package host

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"syscall"

	"github.com/armon/circbuf"
	acp "github.com/coder/acp-go-sdk"
)

// A terminal is one command the agent asked the host to run. The user approves
// each command, output is bounded, and every session's terminals close with it.
type acpTerminal struct {
	cmd     *exec.Cmd
	out     *capture
	scratch string
	done    chan struct{}
	code    *int64
	sig     *string
	once    sync.Once
}

// Keep a byte tail across stdout and stderr writes. Delay allocation until
// the first output and avoid shifting the whole tail on each small write.
type capture struct {
	mu    sync.Mutex
	limit int
	tail  *circbuf.Buffer
}

func (c *capture) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.tail == nil {
		tail, err := circbuf.NewBuffer(int64(c.limit))
		if err != nil {
			return 0, err
		}
		c.tail = tail
	}
	return c.tail.Write(p)
}

func (c *capture) text() (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.tail == nil {
		return "", false
	}
	// ACP truncates at a character boundary. Clean only the snapshot so an
	// incomplete final rune can still be completed by the next write.
	return strings.ToValidUTF8(c.tail.String(), ""), c.tail.TotalWritten() > c.tail.Size()
}

func (t *acpTerminal) finish(err error) {
	if exit, ok := err.(*exec.ExitError); ok {
		if code := int64(exit.ExitCode()); code >= 0 {
			t.code = &code
		}
		if status, ok := exit.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			text := status.Signal().String()
			t.sig = &text
		}
	} else if err == nil {
		code := int64(0)
		t.code = &code
	}
	if t.scratch != "" {
		_ = os.RemoveAll(t.scratch)
	}
	close(t.done)
}

func (t *acpTerminal) stop() {
	t.once.Do(func() {
		if t.cmd.Process != nil {
			// The command leads its own process group, so one signal ends the
			// children it started.
			_ = killGroup(t.cmd.Process)
		}
	})
}

func (a *externalAgent) CreateTerminal(ctx context.Context, r acp.CreateTerminalRequest) (acp.CreateTerminalResponse, error) {
	ctx, cancel, err := a.requestContext(ctx, r.SessionId)
	if err != nil {
		return acp.CreateTerminalResponse{}, err
	}
	defer cancel()
	cwd, err := a.approveTerminal(ctx, r)
	if err != nil {
		return acp.CreateTerminalResponse{}, err
	}
	id, err := a.startTerminal(ctx, cwd, r)
	return acp.CreateTerminalResponse{TerminalId: id}, err
}

func (a *externalAgent) approveTerminal(ctx context.Context, r acp.CreateTerminalRequest) (string, error) {
	if !sandboxAvailable || a.dialogs.Confirm == nil || r.Command == "" || len(r.Command) > 1024 || len(r.Args) > 256 {
		return "", errAccess
	}
	cwd := a.cwd
	if r.Cwd != nil && *r.Cwd != "" {
		resolved, err := a.inside(*r.Cwd)
		if err != nil {
			return "", err
		}
		cwd = resolved
	}
	return cwd, a.confirmAction(ctx, "acp-shell", acpCommandLine(r))
}

func acpCommandLine(r acp.CreateTerminalRequest) string {
	line := strings.TrimSpace(r.Command + " " + strings.Join(r.Args, " "))
	return line[:min(len(line), 2048)]
}

func (a *externalAgent) startTerminal(ctx context.Context, cwd string, r acp.CreateTerminalRequest) (acp.TerminalId, error) {
	term, err := a.prepareTerminal(cwd, r)
	if err != nil {
		return "", err
	}
	id, err := a.terminals.start(ctx, term)
	if err != nil {
		_ = os.RemoveAll(term.scratch)
	}
	return id, err
}

func acpEnvironment(scratch string, r acp.CreateTerminalRequest) []string {
	env := []string{"PATH=/usr/bin:/bin:/usr/sbin:/sbin", "LANG=en_US.UTF-8", "TMPDIR=" + scratch}
	for _, name := range []string{"HOME", "USER", "LOGNAME"} {
		if value, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+value)
		}
	}
	for _, extra := range r.Env {
		if extra.Name == "" || len(extra.Name) > 128 || strings.ContainsAny(extra.Name, "=\x00") || strings.ContainsRune(extra.Value, 0) {
			continue
		}
		if extra.Name == "TMPDIR" {
			continue
		}
		env = append(env, extra.Name+"="+extra.Value)
	}
	return env
}

func (a *externalAgent) prepareTerminal(cwd string, r acp.CreateTerminalRequest) (*acpTerminal, error) {
	if !executable(a.core) {
		return nil, errRuntime
	}
	scratch, err := os.MkdirTemp("", "kipivo-acp-tmp-")
	if err != nil {
		return nil, errStore
	}
	cmd := a.sandboxCommand(cwd, scratch, r)
	out := &capture{limit: acpOutputLimit(r.OutputByteLimit)}
	cmd.Stdout, cmd.Stderr = out, out
	return &acpTerminal{cmd: cmd, out: out, scratch: scratch, done: make(chan struct{})}, nil
}

func acpOutputLimit(requested *int64) int {
	if requested == nil || *requested <= 0 {
		return 64 << 10
	}
	return int(min(*requested, 1<<20))
}

func (a *externalAgent) sandboxCommand(cwd, scratch string, r acp.CreateTerminalRequest) *exec.Cmd {
	sandboxArgs := make([]string, 0, len(r.Args)+10)
	sandboxArgs = append(sandboxArgs, "exec", "--root", a.cwd, "--cwd", cwd, "--scratch", scratch, "--allow-write", "--", r.Command)
	sandboxArgs = append(sandboxArgs, r.Args...)
	cmd := exec.Command(a.core, sandboxArgs...)
	cmd.Dir = cwd
	cmd.Env = acpEnvironment(scratch, r)
	groupProcess(cmd)
	return cmd
}

// ACP commands have no connection to the interactive PTYs in the workbench.
// Serialize process registration with shutdown, independently of RPC events.
type acpTerminals struct {
	mu     sync.Mutex
	items  map[acp.TerminalId]*acpTerminal
	next   int
	closed bool
}

const maxACPTerminals = 32

func (t *acpTerminals) start(ctx context.Context, term *acpTerminal) (acp.TerminalId, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if ctx.Err() != nil || t.closed {
		return "", errStopped
	}
	if len(t.items) >= maxACPTerminals {
		return "", errLimit
	}
	if err := term.cmd.Start(); err != nil {
		return "", errACP
	}
	if t.items == nil {
		t.items = make(map[acp.TerminalId]*acpTerminal)
	}
	t.next++
	id := acp.TerminalId("t" + strconv.Itoa(t.next))
	t.items[id] = term
	go func() { term.finish(term.cmd.Wait()) }()
	return id, nil
}

func (t *acpTerminals) close() {
	t.mu.Lock()
	t.closed = true
	items := t.items
	t.items = nil
	t.mu.Unlock()
	for _, term := range items {
		term.stop()
	}
}

func (a *externalAgent) terminal(session acp.SessionId, id acp.TerminalId) *acpTerminal {
	if session != a.session() {
		return nil
	}
	t := &a.terminals
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.items[id]
}

func (a *externalAgent) TerminalOutput(_ context.Context, r acp.TerminalOutputRequest) (acp.TerminalOutputResponse, error) {
	term := a.terminal(r.SessionId, r.TerminalId)
	if term == nil {
		return acp.TerminalOutputResponse{}, errInvalid
	}
	// Output stays readable after the command exits, which is how an agent
	// collects the result of a finished command.
	output, truncated := term.out.text()
	var status *acp.TerminalExitStatus
	select {
	case <-term.done:
		status = &acp.TerminalExitStatus{ExitCode: term.code, Signal: term.sig}
	default:
	}
	return acp.TerminalOutputResponse{Output: output, Truncated: truncated, ExitStatus: status}, nil
}

func (a *externalAgent) WaitForTerminalExit(ctx context.Context, r acp.WaitForTerminalExitRequest) (acp.WaitForTerminalExitResponse, error) {
	term := a.terminal(r.SessionId, r.TerminalId)
	if term == nil {
		return acp.WaitForTerminalExitResponse{}, errInvalid
	}
	select {
	case <-term.done:
		return acp.WaitForTerminalExitResponse{ExitCode: term.code, Signal: term.sig}, nil
	case <-ctx.Done():
		return acp.WaitForTerminalExitResponse{}, errStopped
	}
}

func (a *externalAgent) KillTerminal(_ context.Context, r acp.KillTerminalRequest) (acp.KillTerminalResponse, error) {
	term := a.terminal(r.SessionId, r.TerminalId)
	if term == nil {
		return acp.KillTerminalResponse{}, errInvalid
	}
	term.stop()
	return acp.KillTerminalResponse{}, nil
}

func (a *externalAgent) ReleaseTerminal(_ context.Context, r acp.ReleaseTerminalRequest) (acp.ReleaseTerminalResponse, error) {
	if r.SessionId != a.session() {
		return acp.ReleaseTerminalResponse{}, errInvalid
	}
	t := &a.terminals
	t.mu.Lock()
	term := t.items[r.TerminalId]
	delete(t.items, r.TerminalId)
	t.mu.Unlock()
	if term != nil {
		term.stop()
	}
	return acp.ReleaseTerminalResponse{}, nil
}
