package host

import (
	"context"
	"sync/atomic"
	"time"
)

const (
	accountSetup    = "setup"
	accountLocal    = "local"
	accountSignedIn = "signedIn"
	accountOffline  = "offline"
)

// AccountInfo exposes the short approval code. Device credentials, session
// identifiers, owner keys and storage paths remain in the host.
type AccountInfo struct {
	Origin          string `json:"origin"`
	Status          string `json:"status"`
	Name            string `json:"name"`
	Email           string `json:"email"`
	Code            string `json:"code"`
	Expires         int64  `json:"expires"`
	Next            int64  `json:"next"`
	Note            string `json:"note"`
	Epoch           int    `json:"epoch"`
	HasLocalHistory bool   `json:"hasLocalHistory"`
	HasLocalTasks   bool   `json:"hasLocalTasks"`
}
type deviceAccount struct {
	dialogs   Dialogs
	runtime   Runtime
	accountID string
	site      issuer
	token     string
	info      AccountInfo
	flow      atomic.Pointer[deviceFlow]
}

func (a *deviceAccount) public() AccountInfo {
	v := a.info
	v.Origin = string(a.site)
	if v.Status == "" {
		v.Status = accountSetup
	}
	if flow := a.flow.Load(); flow != nil && flow.code != "" {
		v.Code = flow.code
		v.Expires = flow.expires.UnixMilli()
		v.Next = min(flow.next.UnixMilli(), v.Expires)
	}
	return v
}
func (h *Host) CancelLogin(code string) bool {
	flow := h.auth.flow.Load()
	return code != "" && flow != nil && flow.code == code && h.auth.flow.CompareAndSwap(flow, nil)
}

func (a *deviceAccount) reset() {
	a.token = ""
	a.accountID = ""
	a.info = AccountInfo{Epoch: a.info.Epoch + 1}
}

func (a *deviceAccount) owner() string {
	if !a.ready() {
		return ""
	}
	return a.accountID
}

func (a *deviceAccount) offline() bool { return a.info.Status == accountOffline }

func (a *deviceAccount) ready() bool {
	return a.accountID != "" && (a.info.Status == accountLocal || a.info.Status == accountSignedIn)
}

func (a *deviceAccount) installViewer(v viewer, status, token, note string) {
	epoch := a.info.Epoch
	change := a.accountID != v.owner || a.info.Status != status
	if change {
		epoch++
	}
	a.accountID = v.owner
	a.token = token
	a.info = AccountInfo{Status: status, Name: v.name, Email: v.email, Epoch: epoch, Note: note}
}

func (a *deviceAccount) refresh(ctx context.Context) {
	token, local, err := a.selection()
	if err != nil {
		a.installViewer(viewer{}, accountOffline, "", "storage")
		return
	}
	if token == "" {
		if local.Selected {
			a.installViewer(viewer{owner: local.owner()}, accountLocal, "", "")
		} else {
			a.installViewer(viewer{}, accountSetup, "", "")
		}
		return
	}
	v, err := a.site.verify(ctx, token)
	if err == errRevoked {
		a.discardRevoked(token)
		return
	}
	a.applyVerification(token, v, err)
}

// A revoked session cannot retain its workspace even if another window
// replaced the file in the meantime. Never remove the replacement token.
func (a *deviceAccount) discardRevoked(token string) {
	if a.replaceToken(token, "") != nil {
		a.installViewer(viewer{}, accountOffline, "", "storage")
		return
	}
	a.installViewer(viewer{}, accountSetup, "", "revoked")
}

// Ignore an HTTP response for a token another window has already replaced.
func (a *deviceAccount) applyVerification(token string, v viewer, err error) {
	latest, readErr := a.readToken()
	if readErr != nil || latest != token {
		a.installViewer(viewer{}, accountOffline, "", "storage")
		return
	}
	if err != nil {
		if a.token == token && a.accountID != "" && err != errRevoked {
			a.info.Note = "retry"
			return
		}
		a.installViewer(viewer{}, accountOffline, token, "retry")
		return
	}
	a.installViewer(v, accountSignedIn, token, "")
}

func (a *deviceAccount) visitCode(f *deviceFlow) {
	if a.dialogs.Browse == nil || a.dialogs.Browse(string(a.site)+"/device?user_code="+f.code) != nil {
		a.info.Note = "browser"
	}
}

func (a *deviceAccount) pollLogin(ctx context.Context, flow *deviceFlow) {
	if !time.Now().Before(flow.expires) {
		a.flow.CompareAndSwap(flow, nil)
		a.info.Note = "expired"
		return
	}
	if time.Now().Before(flow.next) {
		return
	}
	token, note := a.site.exchange(flow)
	if !a.acceptExchange(ctx, flow, token) {
		return
	}
	a.info.Note = note
	if token == "" {
		if note != "" && note != "retry" {
			a.flow.CompareAndSwap(flow, nil)
		}
		return
	}
	a.finishLogin(ctx, flow, token)
}

// Exchange runs to completion even if the user cancels. Never leave a
// late token active at the issuer.
func (a *deviceAccount) acceptExchange(ctx context.Context, flow *deviceFlow, token string) bool {
	if a.flow.Load() != flow || ctx.Err() != nil || time.Now().After(flow.expires) {
		a.flow.CompareAndSwap(flow, nil)
		if token != "" {
			a.site.revoke(token)
		}
		if time.Now().After(flow.expires) {
			a.info.Note = "expired"
		}
		return false
	}
	return true
}

func (a *deviceAccount) finishLogin(ctx context.Context, flow *deviceFlow, token string) {
	v, err := a.site.verify(ctx, token)
	if !a.flow.CompareAndSwap(flow, nil) || ctx.Err() != nil {
		a.site.revoke(token)
		return
	}
	if err != nil || time.Now().After(flow.expires) {
		a.site.revoke(token)
		a.info.Note = "failed"
		return
	}
	if a.replaceToken("", token) != nil {
		a.site.revoke(token)
		a.info.Note = "storage"
		return
	}
	a.installViewer(v, accountSignedIn, token, "")
}

func (a *deviceAccount) apply(ctx context.Context, action, locale string) error {
	if action == "local" {
		return a.selectLocal(ctx)
	}
	if a.site == "" && action != "refresh" {
		return errAccount
	}
	f := a.flow.Load()
	switch action {
	case "begin":
		return a.begin(ctx, locale)
	case "visit":
		if f == nil || time.Now().After(f.expires) {
			return errAccount
		}
		a.visitCode(f)
	case "poll":
		if f != nil {
			a.pollLogin(ctx, f)
		}
	case "cancel":
		a.flow.Store(nil)
		a.info.Note = ""
	case "refresh":
		if f == nil {
			a.refresh(ctx)
		}
	case "signout":
		return a.signOut(ctx, locale)
	default:
		return errInvalid
	}
	return nil
}
func (a *deviceAccount) begin(ctx context.Context, locale string) error {
	// Reserve the flow before the modal and HTTP request. Open or Close can
	// invalidate this reservation even before the issuer returns a code.
	pending := &deviceFlow{}
	if (a.info.Status != accountSetup && a.info.Status != accountLocal) || !a.flow.CompareAndSwap(nil, pending) {
		return errInvalid
	}
	defer a.flow.CompareAndSwap(pending, nil)
	if a.dialogs.Confirm == nil || !a.dialogs.Confirm(ctx, "signin", locale, string(a.site), "") || ctx.Err() != nil {
		return nil
	}
	return a.issueCode(ctx, pending)
}

func (a *deviceAccount) issueCode(ctx context.Context, pending *deviceFlow) error {
	if a.flow.Load() != pending {
		return errGone
	}
	if current, err := a.readToken(); err != nil || current != "" {
		a.refresh(ctx)
		return nil
	}
	flow, err := a.site.issue(ctx)
	if err != nil {
		return err
	}
	if ctx.Err() != nil || !a.flow.CompareAndSwap(pending, flow) {
		return errGone
	}
	a.info.Note = ""
	a.visitCode(flow)
	return nil
}
func (a *deviceAccount) signOut(ctx context.Context, locale string) error {
	if a.flow.Load() != nil || a.token == "" {
		return errAccount
	}
	if a.dialogs.Confirm == nil || !a.dialogs.Confirm(ctx, "signout", locale, string(a.site), "") || ctx.Err() != nil {
		return nil
	}
	previous := a.token
	if a.replaceToken(previous, "") != nil {
		a.refresh(ctx)
		a.info.Note = "storage"
		return nil
	}
	note := ""
	if !a.site.revoke(previous) {
		note = "revokeFailed"
	}
	a.installViewer(viewer{}, accountSetup, "", note)
	return nil
}

// Account remains available while the workspace is locked. It is the only
// mutating operation permitted before the user has chosen an identity.
func (h *Host) Account(ctx context.Context, rev int, action, locale string) (State, error) {
	if !h.mu.TryLock() {
		return State{}, errBusy
	}
	defer h.mu.Unlock()
	if h.space.version != rev || h.auth.info.Status == "" || ctx.Err() != nil {
		return State{}, errGone
	}
	if h.turns.busy() {
		return State{}, errBusy
	}
	if h.runtime.terminalProfile != "" {
		return State{}, errAccount
	}
	epoch := h.auth.info.Epoch
	if action == "importHistory" || action == "moveTasks" {
		if err := h.transferLocal(ctx, action, locale); err != nil {
			return State{}, err
		}
	} else if err := h.auth.apply(ctx, action, locale); err != nil {
		return State{}, err
	}
	h.activateAccount(epoch, false)
	if epoch != h.auth.info.Epoch || action == "refresh" {
		h.syncPreferencesLocked(ctx)
		h.refreshImportOptions()
	}
	return h.publish(), nil
}

// An identity or offline transition invalidates every project-scoped grant.
// A locked window has no conversation, task lease or recent project list.
func (h *Host) activateAccount(epoch int, reopening bool) {
	if !reopening && epoch == h.auth.info.Epoch {
		return
	}
	// Defer reading provider credentials until an identity is ready. A
	// damaged provider file must not prevent sign-out or display stale data.
	if h.auth.ready() {
		profiles, err := h.runtime.publicModels()
		if err != nil {
			h.auth.installViewer(viewer{}, accountOffline, "", "storage")
		} else {
			h.space.sources.profiles = profiles
		}
	}
	if epoch != h.auth.info.Epoch {
		h.disconnectTaskWindow()
		h.release()
		h.terminals.Reset()
		h.lastWrite = nil
		h.space.clearProject()
	}
	h.loadLocalSettings()
	if !h.auth.ready() {
		h.space.sources.profiles = nil
		return
	}
	if h.space.current == nil {
		h.loadLibrary()
		h.space.startChat(h.space.defaultSourceID())
	}
	h.connectTaskWindow()
}
