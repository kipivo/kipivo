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
	onPublish        func(State)
	mu               sync.RWMutex
	space            workspace
	turns            turnManager
	auth             deviceAccount
	terminals        terminal.Manager
	runtime          Runtime
	dialogs          Dialogs
	gitPaths         []string // Visible Git paths for this revision, replaced as a unit.
	lastWrite        *WriteBatch
	webSearchMu      sync.Mutex
	taskWindow       *taskWindow
	localHistoryHint localHistoryHint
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
	r.mcp = newMCPBridge(r.Profile)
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
	if !h.auth.ready() || h.space.current == nil {
		// Onboarding only needs appearance and the device login state. In
		// particular, never publish the previous profile's instructions.
		settings := defaultUserSettings()
		settings.Locale, settings.Theme = h.space.settings.Locale, h.space.settings.Theme
		return State{
			Account: h.auth.public(), Revision: h.space.version, Settings: settings,
			SettingsSync: h.baseSyncStatus(), WebSearchDisabled: true, PromptLimits: promptLimits,
			Profiles: []Profile{}, Shells: []ShellOption{}, Chats: []Chat{},
			Messages: []Exchange{}, Recent: []RecentProject{},
		}
	}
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
	if h.runtime.terminalProfile != "" {
		profiles, err := h.runtime.publicModels()
		if err != nil {
			return State{}, err
		}
		h.space.sources.profiles = profiles
		// A terminal has its own profile. It never opens a desktop identity,
		// restores desktop chats or records piped input.
		h.auth.installViewer(viewer{owner: legacyLocalOwner}, accountLocal, "", "")
		h.loadLocalSettings()
		h.space.clearProject()
		h.space.startChat(h.space.defaultSourceID())
		return h.publish(), nil
	}
	if !h.space.folder.valid() {
		h.space.folder = identity{}
	}
	epoch := h.auth.info.Epoch
	h.auth.refresh(ctx)
	h.activateAccount(epoch, true)
	h.syncPreferencesLocked(ctx)
	h.refreshImportOptions()
	return h.publish(), nil
}

func (h *Host) Close() {
	if h.runtime.mcp != nil {
		h.runtime.mcp.close()
	}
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

func (h *Host) checkRevision(rev int) error {
	if h.space.version != rev {
		return errGone
	}
	if !h.auth.ready() || h.space.current == nil {
		if h.auth.info.Status == accountSetup || h.auth.offline() {
			return errAccount
		}
		return errGone
	}
	return nil
}

// The caller holds mu on success. Never retain a checked revision across a
// dialog without rechecking it immediately before the side effect.
func (h *Host) lockRevision(rev int) error {
	if !h.mu.TryLock() {
		return errBusy
	}
	if err := h.checkRevision(rev); err != nil {
		h.mu.Unlock()
		return err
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
	if err := h.checkRevision(rev); err != nil {
		h.mu.RUnlock()
		return err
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
