package browser

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/input"
	cdpruntime "github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/chromedp"
)

// reference is where a snapshot ref pointed. Only the browser node identity is
// kept: no selector, script or handle from the model reaches the page.
type reference struct{ backend cdp.BackendNodeID }

// One Session belongs to one Pi turn. The worker pipe serializes actions.
// Ref numbers never rewind, even after an explicit close and reopen.
type Session struct {
	chrome *chrome
	refs   map[string]reference
	next   int
	idle   *time.Timer
}

// Run returns only the bounded text snapshot. The host must verify that the
// request's hostname matches the outstanding user grant before calling Run.
func (s *Session) Run(ctx context.Context, host, raw string) (string, error) {
	a, err := parse(host, raw)
	if err != nil {
		return "", err
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if s.chrome != nil && s.chrome.host != host {
		return "", ErrDenied
	}
	if s.idle != nil {
		s.idle.Stop()
		s.idle = nil
	}
	if s.chrome != nil && s.chrome.ctx.Err() != nil {
		s.Close()
	}
	if s.chrome == nil {
		if a.kind != "open" {
			return "", ErrDenied
		}
		ch, err := launch(ctx, host)
		if err != nil {
			return "", err
		}
		s.chrome = ch
	}
	ch := s.chrome
	// Only an individual operation has a deadline. The browser lives until the
	// owning turn ends, is stopped, or goes idle between operations.
	op, cancel := context.WithTimeout(ch.ctx, 12*time.Second)
	defer cancel()
	stop := context.AfterFunc(ctx, cancel)
	defer stop()
	page, err := s.act(op, a)
	if errors.Is(err, errStale) {
		if fresh, ok := s.recovered(op); ok {
			return fresh, nil
		}
	}
	if err != nil {
		s.Close()
		return "", err
	}
	s.idle = time.AfterFunc(time.Minute, ch.abort)
	return page, nil
}

func (s *Session) Close() {
	if s.idle != nil {
		s.idle.Stop()
		s.idle = nil
	}
	if s.chrome != nil {
		s.chrome.close()
		s.chrome = nil
	}
	// Refs belong to the document that held them. The counter keeps counting so
	// a reopened page never reuses a ref the model has already seen.
	s.refs = nil
}

func (s *Session) act(ctx context.Context, a action) (string, error) {
	switch a.kind {
	case "open":
		if err := chromedp.Do(ctx, chromedp.Navigate(a.arg)); err != nil {
			return "", err
		}
		s.refs = nil
	case "back":
		if err := chromedp.Do(ctx, chromedp.NavigateBack()); err != nil {
			return "", err
		}
		s.refs = nil
	case "click":
		const click = `function(){
			this.scrollIntoView({block:"center",inline:"center"});
			this.click();
			return true;
		}`
		if err := s.actOn(ctx, a.arg, click); err != nil {
			return "", err
		}
	case "fill":
		if err := s.fill(ctx, a.arg, a.text); err != nil {
			return "", err
		}
	case "press":
		if err := chromedp.Do(ctx, chromedp.KeyEvent(keys[a.arg])); err != nil {
			return "", err
		}
	case "scroll":
		if err := s.scroll(ctx, a.arg); err != nil {
			return "", err
		}
	case "snapshot":
	default:
		return "", ErrDenied
	}
	return s.snapshot(ctx)
}

// fill focuses the field, selects what is there and inserts the text the way a
// keyboard would, so the page's own input and change handlers run.
func (s *Session) fill(ctx context.Context, ref, text string) error {
	const focus = `function(){
		this.focus();
		if (typeof this.select === "function") { this.select(); return true; }
		if (typeof this.setSelectionRange === "function" && typeof this.value === "string") {
			this.setSelectionRange(0, this.value.length);
		}
		return true;
	}`
	if err := s.actOn(ctx, ref, focus); err != nil {
		return err
	}
	err := chromedp.Do(ctx, chromedp.Func(func(ctx context.Context, t *chromedp.Target) error {
		_, err := cdp.Call(ctx, t, input.InsertText, input.InsertTextParams{Text: text})
		return err
	}))
	return err
}

func (s *Session) scroll(ctx context.Context, direction string) error {
	y := 600
	if direction == "up" {
		y = -600
	}
	_, err := chromedp.Run(ctx, chromedp.Evaluate[bool]("window.scrollBy(0,"+strconv.Itoa(y)+");true"))
	return err
}

// actOn calls one fixed function on the node a ref names. A ref the page has
// replaced since the snapshot resolves to nothing, which ends as a stale ref.
func (s *Session) actOn(ctx context.Context, ref, declaration string) error {
	r, ok := s.refs[ref]
	if !ok {
		return errStale
	}
	return chromedp.Do(ctx, chromedp.Func(func(ctx context.Context, t *chromedp.Target) error {
		node, err := cdp.Call(ctx, t, dom.ResolveNode, dom.ResolveNodeParams{BackendNodeID: r.backend})
		if err != nil || node.Object == nil {
			return errStale
		}
		byValue := true
		result, err := cdp.Call(ctx, t, cdpruntime.CallFunctionOn, cdpruntime.CallFunctionOnParams{
			FunctionDeclaration: declaration,
			ObjectID:            node.Object.ObjectID,
			ReturnByValue:       &byValue,
		})
		if err != nil {
			return errStale
		}
		if result.ExceptionDetails != nil {
			return errPage
		}
		return nil
	}))
}

// recovered answers a stale ref with the current snapshot, so the model can
// pick a new ref instead of losing the session.
func (s *Session) recovered(ctx context.Context) (string, bool) {
	if s.chrome == nil || s.chrome.ctx.Err() != nil {
		return "", false
	}
	fresh, err := s.snapshot(ctx)
	if err != nil {
		return "", false
	}
	return "The page changed, so that ref no longer applies. Current snapshot:\n" + fresh, true
}

type chrome struct {
	host, home string
	ctx        context.Context
	tab        *chromedp.Target
	abort      context.CancelFunc
	release    context.CancelFunc
	deny       net.Listener
}

// Look only in application directories, never the project, a supplied URL or
// an executable named by the model.
func executable() (string, error) {
	var paths []string
	if runtime.GOOS == "darwin" {
		dirs := []string{"/Applications"}
		if home, err := os.UserHomeDir(); err == nil && filepath.IsAbs(home) {
			dirs = append(dirs, filepath.Join(home, "Applications"))
		}
		for _, dir := range dirs {
			for _, name := range []string{"Google Chrome", "Chromium", "Google Chrome for Testing"} {
				paths = append(paths, filepath.Join(dir, name+".app", "Contents", "MacOS", name))
			}
		}
	} else {
		paths = []string{"/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"}
	}
	for _, p := range paths {
		if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0111 != 0 {
			return p, nil
		}
	}
	return "", os.ErrNotExist
}

// Available reports whether this Mac has a browser the agent can drive.
func Available() bool {
	_, err := executable()
	return err == nil
}

func launch(parent context.Context, host string) (*chrome, error) {
	exe, err := executable()
	if err != nil {
		return nil, err
	}
	home, err := os.MkdirTemp("", "kipivo-browser-")
	if err != nil {
		return nil, err
	}
	deny, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		os.RemoveAll(home)
		return nil, err
	}
	go allowOnly(deny, host)

	// The browser outlives the call that started it: a turn opens the page and
	// then acts on it. The session, its idle timer and Close own this lifetime,
	// so the caller's per-call deadline must not end it.
	lifetime, abort := context.WithCancel(context.WithoutCancel(parent))
	alloc, release := chromedp.NewExecAllocator(lifetime,
		chromedp.ExecPath(exe), chromedp.Headless, chromedp.NoFirstRun, chromedp.NoDefaultBrowserCheck,
		chromedp.NoInheritEnv, chromedp.Env("HOME="+home, "TMPDIR="+home, "CFFIXED_USER_HOME="+home, "PATH=/usr/bin:/bin", "LANG=en_US.UTF-8"),
		chromedp.ModifyCmdFunc(func(cmd *exec.Cmd) { cmd.Dir = home }),
		chromedp.UserDataDir(filepath.Join(home, "profile")),
		chromedp.StartTimeout(10*time.Second),
		chromedp.Flag("remote-debugging-pipe", true), chromedp.Flag("no-sandbox", false),
		chromedp.Flag("disable-background-networking", true), chromedp.Flag("disable-component-update", true),
		chromedp.Flag("disable-extensions", true), chromedp.Flag("disable-sync", true),
		chromedp.Flag("use-mock-keychain", true), chromedp.Flag("password-store", "basic"),
		chromedp.Flag("disable-quic", true), chromedp.Flag("dns-prefetch-disable", true),
		chromedp.Flag("force-webrtc-ip-handling-policy", "disable_non_proxied_udp"),
		// Every request, including frames, workers and WebSockets, reaches the
		// local proxy, which forwards only the granted host. Nothing bypasses
		// it, not even loopback.
		chromedp.ProxyServer("http://"+deny.Addr().String()),
		chromedp.Flag("proxy-bypass-list", "<-loopback>"),
		chromedp.Flag("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE "+host),
	)
	quiet := func(string, ...any) {}
	ctx, stop := chromedp.NewContext(alloc, chromedp.WithLogf(quiet), chromedp.WithErrorf(quiet))
	ch := &chrome{host: host, home: home, deny: deny, ctx: ctx, abort: abort, release: func() { stop(); release() }}
	timer := time.AfterFunc(15*time.Second, abort)
	defer timer.Stop()
	if err := chromedp.Do(ctx); err != nil {
		ch.close()
		return nil, err
	}
	ch.tab = chromedp.FromContext(ctx).Target
	if err := ch.guard(); err != nil {
		ch.close()
		return nil, err
	}
	return ch, nil
}

// guard turns on the domains a snapshot and its refs read from. Network
// policy is not decided here: allowOnly decides every request Chrome makes.
func (ch *chrome) guard() error {
	return chromedp.Do(ch.ctx, chromedp.Func(func(ctx context.Context, t *chromedp.Target) error {
		_, err := cdp.Call(ctx, t, dom.Enable, dom.EnableParams{})
		return err
	}))
}

func (ch *chrome) close() {
	if ch.tab != nil && ch.ctx.Err() == nil {
		ctx, cancel := context.WithTimeout(ch.ctx, 2*time.Second)
		_ = chromedp.Cancel(ctx)
		cancel()
	}
	ch.abort()
	ch.release()
	ch.deny.Close()
	_ = os.RemoveAll(ch.home)
}
