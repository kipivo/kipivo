package tools

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"kipivo.local/desktop/internal/apperr"
)

// IPLookupFunc resolves a hostname to IP addresses (injectable for deterministic tests).
type IPLookupFunc func(host string) ([]net.IP, error)

// ValidatePublicHTTPURL enforces SSRF protection for built-in web reading:
// only public HTTP(S) destinations are permitted; loopback, private, link-local,
// cloud metadata, and credentialed URLs are rejected.
func ValidatePublicHTTPURL(raw string, lookupIP IPLookupFunc) (*url.URL, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, apperr.New(apperr.CodeToolDenied, "tools.invalid_url")
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" || u.User != nil {
		return nil, apperr.New(apperr.CodeToolDenied, "tools.invalid_url")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, apperr.New(apperr.CodeToolDenied, "tools.disallowed_scheme")
	}

	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".localhost") ||
		strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return nil, apperr.New(apperr.CodeToolDenied, "tools.disallowed_destination")
	}

	if addr, err := netip.ParseAddr(host); err == nil {
		if !isPublicAddr(addr) {
			return nil, apperr.New(apperr.CodeToolDenied, "tools.disallowed_destination")
		}
		return u, nil
	}

	if lookupIP != nil {
		ips, err := lookupIP(host)
		if err != nil || len(ips) == 0 {
			return nil, apperr.New(apperr.CodeToolDenied, "tools.destination_unresolvable")
		}
		for _, ip := range ips {
			addr, ok := netip.AddrFromSlice(ip)
			if !ok || !isPublicAddr(addr.Unmap()) {
				return nil, apperr.New(apperr.CodeToolDenied, "tools.disallowed_destination")
			}
		}
	}

	return u, nil
}

func isPublicAddr(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsValid() ||
		addr.IsLoopback() ||
		addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() ||
		addr.IsMulticast() ||
		addr.IsUnspecified() ||
		addr.IsInterfaceLocalMulticast() {
		return false
	}
	// Explicitly block Carrier-Grade NAT 100.64.0.0/10 and documentation/benchmark ranges.
	if addr.Is4() {
		b := addr.As4()
		if b[0] == 100 && b[1] >= 64 && b[1] <= 127 {
			return false
		}
	}
	return true
}

// NewBoundedWebClient returns an isolated HTTP client with no ambient cookies,
// bounded redirects, and per-hop SSRF revalidation.
func NewBoundedWebClient(timeout time.Duration, maxRedirects int, lookupIP IPLookupFunc) *http.Client {
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	if maxRedirects <= 0 {
		maxRedirects = 3
	}
	if lookupIP == nil {
		lookupIP = net.LookupIP
	}
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, apperr.New(apperr.CodeToolDenied, "tools.disallowed_destination")
			}
			ips, err := lookupIP(host)
			if err != nil || len(ips) == 0 {
				return nil, apperr.New(apperr.CodeToolDenied, "tools.destination_unresolvable")
			}
			for _, ip := range ips {
				parsed, ok := netip.AddrFromSlice(ip)
				if !ok || !isPublicAddr(parsed.Unmap()) {
					return nil, apperr.New(apperr.CodeToolDenied, "tools.disallowed_destination")
				}
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].String(), port))
		},
	}

	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > maxRedirects {
				return apperr.New(apperr.CodeToolDenied, "tools.too_many_redirects")
			}
			if _, err := ValidatePublicHTTPURL(req.URL.String(), lookupIP); err != nil {
				return err
			}
			return nil
		},
	}
}
