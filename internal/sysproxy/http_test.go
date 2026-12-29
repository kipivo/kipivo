package sysproxy

import (
	"context"
	"net/http"
	"testing"
)

func TestResolverProxyFunc(t *testing.T) {
	t.Setenv("HTTP_PROXY", "")
	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("ALL_PROXY", "")
	t.Setenv("http_proxy", "")
	t.Setenv("https_proxy", "")
	t.Setenv("all_proxy", "")

	r := &Resolver{
		Load: func(context.Context) (Config, error) {
			return Config{
				HTTPS: &Proxy{Scheme: "http", Host: "127.0.0.1", Port: 7890},
			}, nil
		},
	}
	fn := r.ProxyFunc()

	// Remote HTTPS URL gets the configured system proxy.
	req, err := http.NewRequest("GET", "https://api.example.com/v1/health", nil)
	if err != nil {
		t.Fatal(err)
	}
	u, err := fn(req)
	if err != nil || u == nil || u.String() != "http://127.0.0.1:7890" {
		t.Fatalf("unexpected remote proxy: u=%v err=%v", u, err)
	}

	// Loopback URL is implicitly bypassed and goes direct.
	localReq, err := http.NewRequest("GET", "http://127.0.0.1:12345/health", nil)
	if err != nil {
		t.Fatal(err)
	}
	u, err = fn(localReq)
	if err != nil || u != nil {
		t.Fatalf("loopback should go direct, got u=%v err=%v", u, err)
	}
}
