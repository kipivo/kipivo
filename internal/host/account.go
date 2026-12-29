package host

import (
	"context"
	"sync/atomic"
	"time"
)

// AccountInfo is the entire public account surface. Both codes used as
// credentials, session identifiers and file paths remain in the host.
type AccountInfo struct {
	Origin  string `json:"origin"`
	Status  string `json:"status"`
	Name    string `json:"name"`
	Email   string `json:"email"`
	Code    string `json:"code"`
	Expires int64  `json:"expires"`
	Next    int64  `json:"next"`
	Note    string `json:"note"`
	Epoch   int    `json:"epoch"`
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
		v.Status = "guest"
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
	if a.accountID != "" {
		return a.accountID
	}
	return "guest"
}

func (a *deviceAccount) offline() bool { return a.info.Status == "offline" }
func (a *deviceAccount) installViewer(v viewer, status, token, note string) {
	epoch := a.info.Epoch
	change := a.accountID != v.owner || a.offline() != (status == "offline")
	if change {
		epoch++
	}
	a.accountID = v.owner
	a.token = token
	a.info = AccountInfo{Status: status, Name: v.name, Email: v.email, Epoch: epoch, Note: note}
}

func (a *deviceAccount) refresh(ctx context.Context) {
	if a.site == "" {
		return
	}
	token, err := a.readToken()
	if err != nil {
		a.installViewer(viewer{}, "offline", "", "storage")
		return
	}
	if token == "" {
		a.installViewer(viewer{}, "guest", "", "")
		return
	}
	v, err := a.site.verify(ctx, token)
	if err == errRevoked && a.replaceToken(token, "") == nil {
		a.installViewer(viewer{}, "guest", "", "revoked")
		return
	}
	a.applyVerification(token, v, err)
}

// Ignore an HTTP response for a token another window has already replaced.
func (a *deviceAccount) applyVerification(token string, v viewer, err error) {
	latest, readErr := a.readToken()
	if readErr != nil || latest != token {
		a.installViewer(viewer{}, "offline", "", "storage")
		return
	}
	if err != nil {
		if a.token == token && a.accountID != "" && err != errRevoked {
			a.info.Note = "retry"
			return
		}
		a.installViewer(viewer{}, "offline", token, "retry")
		return
	}
	a.installViewer(v, "signedIn", token, "")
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
	a.installViewer(v, "signedIn", token, "")
}

func (a *deviceAccount) apply(ctx context.Context, action, locale string) error {
	if a.site == "" {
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
	if a.accountID != "" || a.offline() || !a.flow.CompareAndSwap(nil, pending) {
		return errInvalid
	}
	defer a.flow.CompareAndSwap(pending, nil)
	if !a.dialogs.Confirm(ctx, "signin", locale, string(a.site), "") || ctx.Err() != nil {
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
	if !a.dialogs.Confirm(ctx, "signout", locale, string(a.site), "") || ctx.Err() != nil {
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
	a.installViewer(viewer{}, "guest", "", note)
	return nil
}
func (h *Host) Account(ctx context.Context, rev int, action, locale string) (State, error) {
	return h.change(rev, func() error {
		epoch := h.auth.info.Epoch
		err := h.auth.apply(ctx, action, locale)
		h.resetAccountIfChanged(epoch)
		if err == nil && (epoch != h.auth.info.Epoch || action == "refresh") {
			h.syncPreferencesLocked(ctx)
		}
		return err
	})
}

// An account or offline transition invalidates all project-scoped resources.
func (h *Host) resetAccountIfChanged(epoch int) {
	if epoch == h.auth.info.Epoch || h.space.current == nil {
		return
	}
	h.disconnectTaskWindow()
	h.connectTaskWindow()
	h.release()
	h.terminals.Reset()
	h.space.clearProject()
	h.loadLibrary()
	h.space.startChat(h.space.defaultSourceID())
}
