package sysproxy

import (
	"net/http"
	"net/url"
)

// DefaultResolver is the shared cached OS proxy resolver.
var DefaultResolver = &Resolver{}

// ProxyFunc returns an http.Transport.Proxy function backed by r.
// Explicit proxy environment variables take precedence; otherwise OS proxy
// settings (macOS scutil/PAC, Windows WinINet, Linux env) are consulted.
func (r *Resolver) ProxyFunc() func(*http.Request) (*url.URL, error) {
	return func(req *http.Request) (*url.URL, error) {
		if req == nil || req.URL == nil {
			return nil, nil
		}
		if u, err := http.ProxyFromEnvironment(req); err != nil || u != nil {
			return u, err
		}
		uri, err := r.Resolve(req.Context(), req.URL.String())
		if err != nil || uri == "" {
			return nil, err
		}
		return url.Parse(uri)
	}
}

// ProxyFunc resolves the proxy for req using DefaultResolver.
func ProxyFunc(req *http.Request) (*url.URL, error) {
	return DefaultResolver.ProxyFunc()(req)
}
