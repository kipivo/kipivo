package account

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"time"
)

type callbackResult struct {
	ticket string
	err    error
}

func authorizationState(raw, provider, origin string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" {
		return ""
	}
	if !((provider == "google" && u.Host == "accounts.google.com" && u.Path == "/o/oauth2/v2/auth") ||
		(provider == "github" && u.Host == "github.com" && u.Path == "/login/oauth/authorize")) {
		return ""
	}
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil || len(q["redirect_uri"]) != 1 || q.Get("redirect_uri") != origin+"/api/auth/callback/"+provider || len(q["state"]) != 1 || q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "" {
		return ""
	}
	return q.Get("state")
}

func loopbackHandler(host, state string, ch chan<- callbackResult) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		q, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil || r.Method != http.MethodGet || r.Host != host || r.URL.Path != "/oauth/callback" || len(q["state"]) != 1 || q.Get("state") != state {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		result := callbackResult{ticket: q.Get("ticket")}
		if q.Has("error") {
			result.err = socialFailure(q.Get("error"))
		} else if decoded, err := base64.RawURLEncoding.Strict().DecodeString(result.ticket); err != nil || len(decoded) != 32 || len(q["ticket"]) != 1 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		select {
		case ch <- result:
			_, _ = io.WriteString(w, "请返回 Kipivo 查看登录结果。可以关闭此页面。")
		default:
			w.WriteHeader(http.StatusGone)
		}
	})
}

// Wait listens only on an OS-assigned IPv4 loopback port for this attempt.
func (flow *BrowserFlow) Wait(ctx context.Context, c *Client, open func(string) error) (string, error) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", socialFailure("browser")
	}
	defer ln.Close()
	raw, err := flow.begin(ctx, c, ln.Addr().(*net.TCPAddr).Port)
	if err != nil {
		return "", err
	}
	state := authorizationState(raw, flow.provider, flow.origin)
	if state == "" || open == nil {
		return "", socialFailure("browser")
	}
	done := make(chan callbackResult, 1)
	server := http.Server{Handler: loopbackHandler(ln.Addr().String(), state, done), ReadTimeout: 5 * time.Second, WriteTimeout: 5 * time.Second, MaxHeaderBytes: 8192, ErrorLog: log.New(io.Discard, "", 0)}
	server.SetKeepAlivesEnabled(false)
	go func() {
		if err := server.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			select {
			case done <- callbackResult{err: socialFailure("browser")}:
			default:
			}
		}
	}()
	defer func() {
		stop, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if server.Shutdown(stop) != nil {
			_ = server.Close()
		}
	}()
	if ctx.Err() != nil {
		return "", socialFailure("cancelled")
	}
	if open(raw) != nil {
		return "", socialFailure("browser")
	}
	select {
	case result := <-done:
		return result.ticket, result.err
	case <-ctx.Done():
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return "", socialFailure("expired")
		}
		return "", socialFailure("cancelled")
	}
}
