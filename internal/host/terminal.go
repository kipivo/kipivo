package host

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"os"

	"path/filepath"
	"sync"

	"time"

	"github.com/creack/pty"
)

var errTerminal = errors.New("TERMINAL_FAILED")

type TerminalRequest struct {
	Action   string `json:"action"`
	ID       string `json:"id"`
	Revision int    `json:"revision"`
	Locale   string `json:"locale"`
	Data     string `json:"data"`
	Cols     int    `json:"cols"`
	Rows     int    `json:"rows"`
}
type TerminalReply struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Data  string `json:"data"`
	Ended bool   `json:"ended"`
}

type terminalManager struct {
	mu   sync.Mutex
	tabs map[string]*shell
}
type shell struct {
	pt    *os.File
	input *os.File
	platformShell
	scratch      string
	data         chan []byte
	closed, done chan struct{}
	writes       sync.Mutex
	once         sync.Once
}

func randomID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("random source unavailable")
	}
	return hex.EncodeToString(b[:])
}
func (req TerminalRequest) size() *pty.Winsize {
	return &pty.Winsize{Cols: uint16(max(2, min(500, req.Cols))), Rows: uint16(max(2, min(250, req.Rows)))}
}
func (s *shell) read() {
	defer close(s.data)
	for {
		b := make([]byte, 16384)
		n, err := s.pt.Read(b)
		if n > 0 {
			select {
			case s.data <- b[:n]:
			case <-s.closed:
				return
			}
		}
		if err != nil {
			return
		}
	}
}
func (s *shell) close() {
	s.once.Do(func() {
		close(s.closed)
		s.stop()
		// Never recursively delete a directory in which a user could have created files.
		if s.scratch != "" {
			_ = os.Remove(s.scratch)
		}
	})
}
func (hub *terminalManager) reset() {
	hub.mu.Lock()
	tabs := hub.tabs
	hub.tabs = nil
	hub.mu.Unlock()
	for _, s := range tabs {
		s.close()
	}
}

func (hub *terminalManager) full() bool {
	hub.mu.Lock()
	defer hub.mu.Unlock()
	return len(hub.tabs) >= 4
}

type shellSpec struct {
	dir, scratch, program string
	size                  *pty.Winsize
}

func prepareShell(folder identity, r TerminalRequest, choice string) (shellSpec, error) {
	spec := shellSpec{dir: folder.path, size: r.size(), program: resolveShell(choice)}
	if spec.dir == "" {
		dir, err := os.MkdirTemp("", "kipivo-shell-")
		if err != nil {
			return shellSpec{}, errTerminal
		}
		spec.dir, spec.scratch = dir, dir
	} else if !folder.valid() {
		return shellSpec{}, errProject
	}
	return spec, nil
}

func (h *Host) newShell(ctx context.Context, r TerminalRequest) (TerminalReply, error) {
	if err := h.lockRevision(r.Revision); err != nil {
		return TerminalReply{}, err
	}
	folder := h.space.folder
	shellChoice := h.space.settings.TerminalShell
	h.mu.Unlock()
	if h.terminals.full() {
		return TerminalReply{}, errLimit
	}
	spec, err := prepareShell(folder, r, shellChoice)
	if err != nil {
		return TerminalReply{}, err
	}
	var reply TerminalReply
	if !h.dialogs.Confirm(ctx, "shell", r.Locale, spec.dir, spec.program) {
		err = errAccess
	} else {
		reply, err = h.startShell(ctx, r.Revision, spec)
	}
	if err != nil && spec.scratch != "" {
		_ = os.Remove(spec.scratch)
	}
	return reply, err
}

func (h *Host) startShell(ctx context.Context, rev int, spec shellSpec) (TerminalReply, error) {
	if err := h.lockRevision(rev); err != nil {
		return TerminalReply{}, err
	}
	defer h.mu.Unlock()
	if ctx.Err() != nil || (spec.scratch == "" && !h.space.folder.valid()) {
		return TerminalReply{}, errGone
	}
	return h.terminals.start(spec)
}

// The host has revalidated the original revision. Serialize registration with
// account resets and recheck capacity after the asynchronous prompt.
func (hub *terminalManager) start(spec shellSpec) (TerminalReply, error) {
	if hub.full() {
		return TerminalReply{}, errLimit
	}
	s, err := spec.launch()
	if err != nil {
		return TerminalReply{}, err
	}
	id := randomID()
	hub.mu.Lock()
	if hub.tabs == nil {
		hub.tabs = make(map[string]*shell)
	}
	hub.tabs[id] = s
	hub.mu.Unlock()
	return TerminalReply{ID: id, Title: filepath.Base(spec.program) + " · " + filepath.Base(spec.dir)}, nil
}

// Terminal handles are issued exclusively to the UI, never to an agent.
func (h *Host) Terminal(ctx context.Context, r TerminalRequest) (TerminalReply, error) {
	if r.Action == "open" {
		return h.newShell(ctx, r)
	}
	return h.terminals.handle(ctx, r)
}
func (hub *terminalManager) handle(ctx context.Context, r TerminalRequest) (TerminalReply, error) {
	hub.mu.Lock()
	s := hub.tabs[r.ID]
	if r.Action == "close" {
		delete(hub.tabs, r.ID)
	}
	hub.mu.Unlock()
	if s == nil {
		return TerminalReply{}, errGone
	}
	switch r.Action {
	case "read":
		return s.poll(ctx)
	case "write":
		return TerminalReply{}, s.write(r.Data)
	case "resize":
		return TerminalReply{}, s.resize(r.size())
	case "close":
		s.close()
		return TerminalReply{}, nil
	default:
		return TerminalReply{}, errInvalid
	}
}

func (s *shell) poll(ctx context.Context) (TerminalReply, error) {
	select {
	case <-ctx.Done():
		return TerminalReply{}, errGone
	case <-time.After(time.Second):
		return TerminalReply{}, nil
	case <-s.closed:
		return TerminalReply{Ended: true}, nil
	case b, ok := <-s.data:
		return TerminalReply{Ended: !ok, Data: base64.StdEncoding.EncodeToString(b)}, nil
	}
}

func (s *shell) write(data string) error {
	if len(data) > 65536 {
		return errLimit
	}
	s.writes.Lock()
	defer s.writes.Unlock()
	if _, err := s.input.WriteString(data); err != nil {
		return errTerminal
	}
	return nil
}
