// Package terminal runs the desktop's interactive PTYs. The host supplies the
// approved shell, working directory, arguments and explicit environment.
package terminal

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/creack/pty"
)

const maxTabs = 4

var (
	ErrFailed = errors.New("TERMINAL_FAILED")
	ErrLimit  = errors.New("terminal limit exceeded")
)

// Spec describes a single approved launch. Scratch marks a temporary directory
// that the manager may remove on close, but only if it is still empty.
type Spec struct {
	Program, Dir string
	Args, Env    []string
	Cols, Rows   int
	Scratch      bool
}

// Manager owns one desktop session's tabs. Its zero value is ready to use.
type Manager struct {
	mu   sync.Mutex
	tabs map[string]*Tab
}

func (m *Manager) Full() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.tabs) >= maxTabs
}

// Start rechecks capacity after consent. Hold the lock through registration
// so neither a concurrent launch nor a reset can miss the new process.
func (m *Manager) Start(id string, spec Spec) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.tabs) >= maxTabs {
		return ErrLimit
	}
	if id == "" || m.tabs[id] != nil || !filepath.IsAbs(spec.Program) || spec.Dir == "" || spec.Env == nil {
		return ErrFailed
	}
	tab, err := spec.launch()
	if err != nil {
		return err
	}
	if m.tabs == nil {
		m.tabs = make(map[string]*Tab)
	}
	m.tabs[id] = tab
	return nil
}

func (m *Manager) Get(id string) *Tab {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.tabs[id]
}

// Close detaches the tab before waiting for its process to exit. It returns
// false for unknown or expired handles.
func (m *Manager) Close(id string) bool {
	m.mu.Lock()
	tab := m.tabs[id]
	delete(m.tabs, id)
	m.mu.Unlock()
	if tab == nil {
		return false
	}
	tab.close()
	return true
}

func (m *Manager) Reset() {
	m.mu.Lock()
	tabs := m.tabs
	m.tabs = nil
	m.mu.Unlock()
	for _, tab := range tabs {
		tab.close()
	}
}

// Tab exposes terminal I/O without handing out process or pipe handles.
type Tab struct {
	pt, input *os.File
	platformShell
	scratch      string
	data         chan []byte
	closed, done chan struct{}
	writes       sync.Mutex
	once         sync.Once
}

func (spec Spec) newTab(pt, input *os.File) *Tab {
	tab := &Tab{
		pt: pt, input: input,
		data: make(chan []byte, 32), closed: make(chan struct{}), done: make(chan struct{}),
	}
	if spec.Scratch {
		tab.scratch = spec.Dir
	}
	return tab
}

func size(cols, rows int) *pty.Winsize {
	return &pty.Winsize{Cols: uint16(max(2, min(500, cols))), Rows: uint16(max(2, min(250, rows)))}
}

func (s *Tab) Resize(cols, rows int) error {
	return s.resize(size(cols, rows))
}

func (s *Tab) read() {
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

func (s *Tab) close() {
	s.once.Do(func() {
		close(s.closed)
		s.stop()
		// The PTY reader closes data after its last read. Join it and release
		// any queued output before reporting the tab closed.
		for range s.data {
		}
		if s.scratch != "" {
			_ = os.Remove(s.scratch)
		}
	})
}

// Poll returns a chunk of raw output, an idle heartbeat or the end of the stream.
func (s *Tab) Poll(ctx context.Context) (data []byte, ended bool, err error) {
	select {
	case <-ctx.Done():
		return nil, false, ctx.Err()
	case <-time.After(time.Second):
		return nil, false, nil
	case <-s.closed:
		return nil, true, nil
	case b, ok := <-s.data:
		return b, !ok, nil
	}
}

func (s *Tab) Write(data string) error {
	if len(data) > 65536 {
		return ErrLimit
	}
	s.writes.Lock()
	defer s.writes.Unlock()
	if _, err := s.input.WriteString(data); err != nil {
		return ErrFailed
	}
	return nil
}
