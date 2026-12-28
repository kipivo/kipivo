// Package browser runs the built-in agent's single-tab, per-turn Chrome session.
package browser

import (
	"encoding/json"
	"errors"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/chromedp/chromedp/kb"
)

// The keys the model may press, as the events Chrome expects.
var keys = map[string]string{
	"Enter":     kb.Enter,
	"Escape":    kb.Escape,
	"Tab":       kb.Tab,
	"ArrowDown": kb.ArrowDown,
	"ArrowUp":   kb.ArrowUp,
	"Space":     " ",
}

var (
	ErrDenied = errors.New("browser action denied")
	errPage   = errors.New("browser page unavailable")
	errStale  = errors.New("browser reference expired")
	label     = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
	element   = regexp.MustCompile(`^@e[1-9][0-9]{0,8}$`)
)

// ValidHost accepts one canonical ASCII hostname. The same value is used as a
// Chrome proxy exception, so wildcards, ports and rule separators are invalid.
func ValidHost(host string) bool {
	if host == "" || len(host) > 253 {
		return false
	}
	parts := strings.Split(host, ".")
	for _, p := range parts {
		if !label.MatchString(p) {
			return false
		}
	}
	// Chromium canonicalizes numeric hosts before applying network rules.
	last := parts[len(parts)-1]
	if strings.Trim(last, "0123456789") == "" || (strings.HasPrefix(last, "0x") && strings.Trim(last[2:], "0123456789abcdef") == "") {
		addr, err := netip.ParseAddr(host)
		return err == nil && addr.Is4() && addr.String() == host
	}
	return true
}

func allowedURL(host, raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Opaque != "" || u.Hostname() != host || (u.Scheme != "https" && u.Scheme != "http") || strings.ContainsAny(raw, "\\\x00\r\n\t") {
		return false
	}
	if u.Host == host {
		return true
	}
	port, err := strconv.ParseUint(u.Port(), 10, 16)
	return err == nil && port > 0 && u.Host == host+":"+u.Port()
}

// The worker sends one typed action. No selectors, scripts, launch options or
// raw protocol commands can be supplied by the model.
type action struct{ kind, arg, text string }

func parse(host, raw string) (action, error) {
	if !ValidHost(host) || len(raw) > 16384 || !utf8.ValidString(raw) {
		return action{}, ErrDenied
	}
	var fields map[string]*string
	if json.Unmarshal([]byte(raw), &fields) != nil {
		return action{}, ErrDenied
	}
	field := func(key string) string {
		if v := fields[key]; v != nil {
			return *v
		}
		return ""
	}
	a := action{kind: field("action")}
	switch a.kind {
	case "open":
		a.arg = field("url")
		if len(fields) == 2 && len(a.arg) <= 2048 && allowedURL(host, a.arg) {
			return a, nil
		}
	case "click", "fill":
		a.arg = field("ref")
		if !element.MatchString(a.arg) {
			break
		}
		if a.kind == "click" && len(fields) == 2 {
			return a, nil
		}
		if a.kind == "fill" && len(fields) == 3 && fields["text"] != nil {
			a.text = field("text")
			if utf8.RuneCountInString(a.text) <= 1024 && !strings.ContainsRune(a.text, 0) {
				return a, nil
			}
		}
	case "press":
		a.arg = field("key")
		if _, ok := keys[a.arg]; ok && len(fields) == 2 {
			return a, nil
		}
	case "scroll":
		a.arg = field("direction")
		if len(fields) == 2 && (a.arg == "up" || a.arg == "down") {
			return a, nil
		}
	case "snapshot", "back":
		if len(fields) == 1 {
			return a, nil
		}
	}
	return action{}, ErrDenied
}
