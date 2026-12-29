package host

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"path/filepath"
	"sync"

	"kipivo/internal/corews"
	"kipivo/internal/terminal"
)

type Dialogs struct {
	Browse  func(string) error
	Reveal  func(string) error
	Trash   func(string) error
	Pick    func(context.Context, bool, string) (string, error)
	Confirm func(context.Context, string, string, string, string) bool
}

// Host coordinates the IPC boundary. Only workspace mutations need exclusive
// access. A running turn uses a captured job until it commits its reply.
type Host struct {
	onPublish   func(State)
	mu          sync.RWMutex
	space       workspace
	turns       turnManager
	auth        deviceAccount
	terminals   terminal.Manager
	runtime     Runtime
	dialogs     Dialogs
	gitPaths    []string // Visible Git paths for this revision, replaced as a unit.
	lastWrite   *WriteBatch
	webSearchMu sync.Mutex
	taskWindow  *taskWindow
}

func randomID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("random source unavailable")
	}
	return hex.EncodeToString(b[:])
}

func New(r Runtime, d Dialogs) *Host {
	return NewObserved(r, d, nil)
}

// The observer runs under the revision lock. It may retain a projection
// and cancel readers, but must never wait for or call back into the host.
func NewObserved(r Runtime, d Dialogs, observer func(State)) *Host {
	r.reader = newReader()
	if executable(r.Core) && r.Profile != "" {
		r.ws = corews.NewClient(corews.NewLauncher(corews.Config{
			Binary:  r.Core,
			DataDir: r.Profile,
			Port:    0,
		}))
	}
	return &Host{
		onPublish: observer,
		runtime:   r, dialogs: d,
		space: newWorkspace(r),
		auth:  deviceAccount{site: issuer(siteOrigin(r.Site, filepath.Base(r.Profile) != "desktop")), runtime: r, dialogs: d},
	}
}

func (h *Host) snapshot() State {
	s := h.space.snapshot(h.auth.public())
	s.WebSearchDisabled = h.webSearchDisabled()
	s.LastWrite = h.lastWrite.public()
	return s
}

// Every successful operation publishes exactly one new revision.
func (h *Host) publish() State {
	h.gitPaths = nil
	h.space.version++
	state := h.snapshot()
	if h.onPublish != nil {
		h.onPublish(state)
	}
	return state
}

func (h *Host) release() {
	h.turns.disconnect()
	h.space.revoke()
}

// Invalidate outstanding login and turn requests before taking the workspace
// lock. Clear any login started concurrently while the page was closing.
func (h *Host) beginReset() func() {
	h.auth.flow.Store(nil)
	resume := h.turns.drain()
	h.mu.Lock()
	h.gitPaths = nil
	h.lastWrite = nil
	h.auth.flow.Store(nil)
	h.release()
	h.terminals.Reset()
	return func() {
		h.mu.Unlock()
		resume()
	}
}

// Reopening the page invalidates every grant, including a pending reply.
func (h *Host) Open(ctx context.Context) (State, error) {
	finish := h.beginReset()
	defer finish()
	profiles, err := h.runtime.config(ctx, ProviderInput{Type: "list"})
	if err != nil {
		return State{}, err
	}
	h.space.sources.profiles = profiles
	h.loadLocalSettings()
	if h.runtime.terminalProfile != "" {
		// A terminal can use saved models and guest tasks, but never opens
		// a desktop account, restores its chats or records piped input.
		h.space.clearProject()
		h.space.startChat(h.space.defaultSourceID())
		return h.publish(), nil
	}
	if !h.space.folder.valid() {
		h.space.folder = identity{}
	}
	epoch := h.auth.info.Epoch
	h.auth.refresh(ctx)
	h.resetAccountIfChanged(epoch)
	h.syncPreferencesLocked(ctx)
	h.connectTaskWindow()
	if h.space.current == nil {
		h.loadLibrary()
		h.space.startChat(h.space.defaultSourceID())
	}
	return h.publish(), nil
}

func (h *Host) Close() {
	if h.runtime.ws != nil {
		_ = h.runtime.ws.Close()
	}
	if h.runtime.reader != nil {
		h.runtime.reader.close()
	}
	finish := h.beginReset()
	defer finish()
	h.disconnectTaskWindow()
	h.space.clearProject()
	h.lastWrite = nil
	h.auth.reset()
	h.space.sources.profiles = nil
	h.space.version++
}

// The caller holds mu on success. Never retain a checked revision across a
// dialog without rechecking it immediately before the side effect.
func (h *Host) lockRevision(rev int) error {
	if !h.mu.TryLock() {
		return errBusy
	}
	if h.space.current == nil || h.space.version != rev {
		h.mu.Unlock()
		return errGone
	}
	return nil
}

// Files, Git state, chat search and the task index refresh together. Readers
// may share a revision, but must never wait behind an approval dialog.
// The caller holds a read lock on success.
func (h *Host) lockReadRevision(rev int) error {
	if !h.mu.TryRLock() {
		return errBusy
	}
	if h.space.current == nil || h.space.version != rev {
		h.mu.RUnlock()
		return errGone
	}
	return nil
}

func (h *Host) projectAt(rev int) (identity, error) {
	if err := h.lockReadRevision(rev); err != nil {
		return identity{}, err
	}
	defer h.mu.RUnlock()
	return h.space.folder, nil
}

// Only one foreground operation can mutate the current workspace. Revisions
// reject stale UI events even when the request was delayed by another dialog.
func (h *Host) lockMutation(rev int) error {
	if err := h.lockRevision(rev); err != nil {
		return err
	}
	if h.turns.busy() {
		h.mu.Unlock()
		return errBusy
	}
	return nil
}

func (h *Host) change(rev int, f func() error) (State, error) {
	if err := h.lockMutation(rev); err != nil {
		return State{}, err
	}
	defer h.mu.Unlock()
	previous, grants := h.space.current, h.space.permissions
	if err := f(); err != nil {
		return State{}, err
	}
	// Session context and approval belong to a conversation and its grants.
	// Editing an unrelated source must leave the active process untouched.
	if h.space.current != previous {
		h.lastWrite = nil
		h.release()
	} else if h.space.permissions != grants {
		h.turns.disconnect()
		h.space.externalApproved = false
	}
	return h.publish(), nil
}
