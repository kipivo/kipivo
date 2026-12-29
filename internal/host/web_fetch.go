package host

import (
	"context"
	"encoding/json"
	"errors"
	"html"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxWebFetchBodyBytes = 256 << 10
	maxWebFetchTextBytes = 24 << 10
	maxWebFetchRedirects = 4
)

var (
	htmlScriptRE = regexp.MustCompile(`(?is)<script\b[^>]*>.*?</script>|<style\b[^>]*>.*?</style>|<noscript\b[^>]*>.*?</noscript>|<svg\b[^>]*>.*?</svg>`)
	htmlTagRE    = regexp.MustCompile(`(?s)<[^>]+>`)
	htmlSpaceRE  = regexp.MustCompile(`[ \t\r]+`)
	htmlLinesRE  = regexp.MustCompile(`\n{3,}`)
)

func isPublicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsValid() &&
		!ip.IsLoopback() &&
		!ip.IsPrivate() &&
		!ip.IsLinkLocalUnicast() &&
		!ip.IsLinkLocalMulticast() &&
		!ip.IsMulticast() &&
		!ip.IsUnspecified()
}

func validatePublicFetchURL(rawURL string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Hostname() == "" || u.User != nil {
		return nil, errInvalid
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return nil, errInvalid
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return nil, errInvalid
	}
	if addr, err := netip.ParseAddr(host); err == nil && !isPublicIP(addr) {
		return nil, errInvalid
	}
	return u, nil
}

func publicFetchHTTPClient(timeout time.Duration) *http.Client {
	dialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 15 * time.Second}
	tr := desktopHTTPTransport.Clone()
	tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, errInvalid
		}
		ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if err != nil || len(ips) == 0 {
			return nil, errInvalid
		}
		var allowed netip.Addr
		for _, ip := range ips {
			if !isPublicIP(ip) {
				return nil, errInvalid
			}
			if !allowed.IsValid() {
				allowed = ip
			}
		}
		return dialer.DialContext(ctx, network, net.JoinHostPort(allowed.String(), port))
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: tr,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxWebFetchRedirects {
				return errors.New("too many redirects")
			}
			_, err := validatePublicFetchURL(req.URL.String())
			return err
		},
	}
}

func extractReadableText(contentType string, raw []byte) string {
	s := string(raw)
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "")
	}
	if strings.Contains(strings.ToLower(contentType), "html") || strings.Contains(strings.ToLower(s[:min(len(s), 512)]), "<html") {
		s = htmlScriptRE.ReplaceAllString(s, " ")
		s = htmlTagRE.ReplaceAllString(s, "\n")
		s = html.UnescapeString(s)
	}
	s = htmlSpaceRE.ReplaceAllString(s, " ")
	lines := strings.Split(s, "\n")
	for i := range lines {
		lines[i] = strings.TrimSpace(lines[i])
	}
	s = strings.TrimSpace(htmlLinesRE.ReplaceAllString(strings.Join(lines, "\n"), "\n\n"))
	if len(s) > maxWebFetchTextBytes {
		s = s[:maxWebFetchTextBytes]
		for !utf8.ValidString(s) && len(s) > 0 {
			s = s[:len(s)-1]
		}
		s += "\n[truncated]"
	}
	return s
}

func (t *tools) webFetch(ctx context.Context, raw string) (string, []byte) {
	if ctx.Err() != nil {
		return "failed", nil
	}
	if !t.canSearchWeb() {
		return "account_required", nil
	}
	var in struct {
		URL string `json:"url"`
	}
	if json.Unmarshal([]byte(raw), &in) != nil {
		return "invalid", nil
	}
	u, err := validatePublicFetchURL(in.URL)
	if err != nil {
		return "invalid", nil
	}
	reqCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "invalid", nil
	}
	req.Header.Set("User-Agent", "Kipivo/0.2")
	req.Header.Set("Accept", "text/html,text/plain,application/json;q=0.9,*/*;q=0.5")
	resp, err := publicFetchHTTPClient(20 * time.Second).Do(req)
	if err != nil {
		return "failed", nil
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "failed", nil
	}
	body, ok := readBoundedBody(resp.Body, maxWebFetchBodyBytes)
	if !ok {
		return "failed", nil
	}
	text := extractReadableText(resp.Header.Get("Content-Type"), body)
	out, err := json.Marshal(map[string]any{
		"url":     resp.Request.URL.String(),
		"status":  resp.StatusCode,
		"content": text,
	})
	if err != nil {
		return "failed", nil
	}
	return "ok", out
}
