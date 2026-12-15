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

var nonPublicPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),       // RFC 1122 "this network"
	netip.MustParsePrefix("100.64.0.0/10"),   // RFC 6598 Carrier-Grade NAT
	netip.MustParsePrefix("192.0.0.0/24"),    // RFC 6890 IETF protocol assignments
	netip.MustParsePrefix("192.0.2.0/24"),    // RFC 5737 TEST-NET-1
	netip.MustParsePrefix("198.18.0.0/15"),   // RFC 2544 benchmarking
	netip.MustParsePrefix("198.51.100.0/24"), // RFC 5737 TEST-NET-2
	netip.MustParsePrefix("203.0.113.0/24"),  // RFC 5737 TEST-NET-3
	netip.MustParsePrefix("240.0.0.0/4"),     // RFC 1112 reserved / broadcast
	netip.MustParsePrefix("64:ff9b::/96"),    // RFC 6052 NAT64 well-known
	netip.MustParsePrefix("64:ff9b:1::/48"),  // RFC 8215 NAT64 local-use
	netip.MustParsePrefix("100::/64"),        // RFC 6666 discard-only
	netip.MustParsePrefix("2001::/32"),       // RFC 4380 Teredo tunneling
	netip.MustParsePrefix("2001:10::/28"),    // RFC 4843 ORCHID
	netip.MustParsePrefix("2001:20::/28"),    // RFC 7343 ORCHIDv2
	netip.MustParsePrefix("2001:db8::/32"),   // RFC 3849 documentation
	netip.MustParsePrefix("2002::/16"),       // RFC 3056 6to4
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
	for _, prefix := range nonPublicPrefixes {
		if prefix.Contains(addr) {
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
			var lastErr error
			for _, ip := range ips {
				conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if dialErr == nil {
					return conn, nil
				}
				lastErr = dialErr
				if ctx.Err() != nil {
					break
				}
			}
			return nil, lastErr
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
