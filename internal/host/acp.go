package host

import (
	"context"
	"io"
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"

	acp "github.com/coder/acp-go-sdk"

	"kipivo/internal/agent"
)

// A trusted ACP process has its own session. Project writes, commands and
// permission requests require one-off decisions and inherit no Pi grant.
type externalAgent struct {
	*child
	rpc       *acp.ClientSideConnection
	cwd       string
	core      string
	mu        sync.Mutex
	id        acp.SessionId
	prompt    *acpPrompt
	terminals acpTerminals
	dialogs   Dialogs
	locale    string
}

// A connection may survive multiple prompts. SDK callbacks carry their own
// RPC contexts, so each operation also needs the lifetime of its prompt.
type acpPrompt struct {
	ctx     context.Context
	emit    func(Event) error
	steps   agent.StepIDs[acp.ToolCallId]
	failure error
}

type gatedReader struct {
	io.Reader
	ready chan struct{}
}

func (r gatedReader) Read(buf []byte) (int, error) { <-r.ready; return r.Reader.Read(buf) }

func startACP(_ context.Context, j job) (session, error) {
	if !j.program.trusted() || !j.folder.valid() {
		return nil, errACP
	}
	c, err := launch(j.folder.path, acpProcessEnv(j.commandSearchDirs), j.program.path)
	if err != nil {
		return nil, errACP
	}
	a := &externalAgent{child: c, cwd: j.folder.path, core: j.runtime.Core, dialogs: j.dialogs, locale: j.locale}
	a.connect()
	return a, nil
}

func acpProcessEnv(extra ...[]string) []string {
	env := []string{"PATH=" + strings.Join(toolSearchDirs(extra...), string(os.PathListSeparator))}
	for _, name := range []string{"HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL"} {
		if value, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+value)
		}
	}
	return env
}

func (a *externalAgent) connect() {
	// The SDK starts reading immediately and its default logger may contain raw
	// malformed frames. Install the discard logger before allowing the first read.
	gate := make(chan struct{})
	a.rpc = acp.NewClientSideConnection(a, a.in, gatedReader{a.out, gate})
	a.rpc.SetLogger(slog.New(slog.DiscardHandler))
	close(gate)
}

func (a *externalAgent) ensureSession(ctx context.Context) error {
	if !a.alive() {
		return errACP
	}
	if a.session() != "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	finish := a.interrupt(ctx, a.kill)
	defer finish()
	if err := a.initialize(ctx); err != nil {
		return err
	}
	return a.newSession(ctx)
}

func (a *externalAgent) initialize(ctx context.Context) error {
	res, err := a.rpc.Initialize(ctx, acp.InitializeRequest{
		ProtocolVersion: acp.ProtocolVersionNumber,
		// The agent may ask the client for files and commands. Each request is
		// approved on its own; advertising the capability grants nothing.
		ClientCapabilities: acp.ClientCapabilities{
			Fs:       acp.FileSystemCapabilities{ReadTextFile: true, WriteTextFile: true},
			Terminal: sandboxAvailable,
		},
	})
	if err != nil || res.ProtocolVersion != acp.ProtocolVersionNumber {
		return errACP
	}
	return nil
}

func (a *externalAgent) newSession(ctx context.Context) error {
	created, err := a.rpc.NewSession(ctx, acp.NewSessionRequest{Cwd: a.cwd, McpServers: []acp.McpServer{}})
	if err != nil || created.SessionId == "" {
		return errACP
	}
	a.mu.Lock()
	a.id = created.SessionId
	a.mu.Unlock()
	return nil
}

func (a *externalAgent) Ask(ctx context.Context, input sessionPrompt, emit func(Event) error) error {
	if err := a.ensureSession(ctx); err != nil {
		return err
	}
	if ctx.Err() != nil {
		return errStopped
	}
	active, end := context.WithCancel(ctx)
	prompt := &acpPrompt{ctx: active, emit: emit, steps: make(map[acp.ToolCallId]int)}
	id := a.setPrompt(prompt)
	finish := a.interrupt(ctx, func() { a.cancelPrompt(id) })
	defer finish()
	answer, err := a.rpc.Prompt(context.Background(), acp.PromptRequest{
		SessionId: id, Prompt: []acp.ContentBlock{acp.TextBlock(input.Text)},
	})
	end()
	a.setPrompt(nil)
	return prompt.result(answer, err)
}

// Detaching the prompt waits for any in-flight notification to finish. Once
// detached its delivery result can be read without holding the session lock.
func (a *externalAgent) setPrompt(p *acpPrompt) acp.SessionId {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.prompt = p
	return a.id
}

// Give session/cancel a chance to finish the turn without invalidating the
// connection. The process watchdog handles agents that ignore it.
func (a *externalAgent) cancelPrompt(id acp.SessionId) {
	short, release := context.WithTimeout(context.Background(), time.Second)
	defer release()
	_ = a.rpc.Cancel(short, acp.CancelNotification{SessionId: id})
}

func (p *acpPrompt) result(answer acp.PromptResponse, err error) error {
	switch {
	case p.failure != nil:
		return p.failure
	case err != nil:
		return errACP
	case answer.StopReason == acp.StopReasonCancelled:
		return errStopped
	case answer.StopReason == acp.StopReasonEndTurn:
		return nil
	default:
		return errACP
	}
}

func (a *externalAgent) session() acp.SessionId {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.id
}

func (a *externalAgent) requestContext(rpc context.Context, id acp.SessionId) (context.Context, context.CancelFunc, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	p := a.prompt
	if p == nil || p.failure != nil || id != a.id {
		return rpc, nil, errAccess
	}
	if rpc.Err() != nil || p.ctx.Err() != nil {
		return rpc, nil, errStopped
	}
	ctx, cancel := context.WithCancel(p.ctx)
	stop := context.AfterFunc(rpc, cancel)
	return ctx, func() { stop(); cancel() }, nil
}

func (*externalAgent) CompleteElicitation(context.Context, acp.CompleteElicitationNotification) error {
	return acp.NewMethodNotFound("unsupported")
}
func (*externalAgent) CreateElicitation(context.Context, acp.CreateElicitationRequest) (acp.CreateElicitationResponse, error) {
	return acp.CreateElicitationResponse{}, acp.NewMethodNotFound("unsupported")
}

func (a *externalAgent) Alive() bool { return a.child.alive() }

func (a *externalAgent) Close() {
	a.terminals.close()
	a.child.close()
}
