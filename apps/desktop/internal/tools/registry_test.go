package tools

import (
	"errors"
	"net"
	"testing"

	"kipivo.local/desktop/internal/apperr"
)

func TestRegistryValidatesBuiltInToolsAndFailsClosedOnUnknown(t *testing.T) {
	lookup := func(host string) ([]net.IP, error) {
		if host == "example.com" {
			return []net.IP{net.ParseIP("93.184.216.34")}, nil
		}
		if host == "internal.example" {
			return []net.IP{net.ParseIP("10.0.0.5")}, nil
		}
		return nil, errors.New("nxdomain")
	}
	reg := NewDefaultRegistry(lookup)

	// Valid search produces canonical digest regardless of whitespace.
	call1, _, err := reg.ValidateProposal("web_search", []byte(`{"query":"  golang sqlite  "}`))
	if err != nil || call1.Capability != CapWebSearch || call1.DisplaySummary != "golang sqlite" {
		t.Fatalf("unexpected web_search validation: %+v (err=%v)", call1, err)
	}
	call2, _, err := reg.ValidateProposal("web_search", []byte(`{"query":"golang sqlite","limit":5}`))
	if err != nil || call1.ArgumentDigest != call2.ArgumentDigest {
		t.Fatalf("expected identical digest for canonicalized args, got %q vs %q", call1.ArgumentDigest, call2.ArgumentDigest)
	}

	// Valid public URL succeeds.
	readCall, _, err := reg.ValidateProposal("fetch_content", []byte(`{"url":"https://example.com/docs"}`))
	if err != nil || readCall.Capability != CapFetchContent || readCall.Destination != "example.com" {
		t.Fatalf("unexpected fetch_content validation: %+v (err=%v)", readCall, err)
	}

	// Unknown tool fails closed.
	_, _, err = reg.ValidateProposal("read_local_file", []byte(`{"path":"/etc/passwd"}`))
	var appErr *apperr.Error
	if !errors.As(err, &appErr) || appErr.Code != apperr.CodeUnsupportedCapability {
		t.Fatalf("expected UNSUPPORTED_CAPABILITY for unknown tool, got %v", err)
	}

	// SSRF destinations must be rejected.
	for _, blocked := range []string{
		"http://127.0.0.1:3001/api/health",
		"http://localhost:5173/",
		"http://[::1]:3001/",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.1/admin",
		"http://192.168.1.1/",
		"https://internal.example/secret",
		"file:///etc/passwd",
		"https://user:pass@example.com/",
	} {
		_, _, err := reg.ValidateProposal("fetch_content", []byte(`{"url":"`+blocked+`"}`))
		if !errors.As(err, &appErr) || appErr.Code != apperr.CodeToolDenied {
			t.Fatalf("expected TOOL_DENIED for %s, got %v", blocked, err)
		}
	}
}
