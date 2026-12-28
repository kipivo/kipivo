package browser

import (
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestValidHost(t *testing.T) {
	for _, host := range []string{"example.com", "a.b.c", "127.0.0.1", "xn--fsq.com"} {
		if !ValidHost(host) {
			t.Fatalf("%q is a usable host", host)
		}
	}
	for _, host := range []string{"", "Example.com", "a..b", "-a.com", "a_b.com", "*.example.com", "example.com:443", "localhost.", "1.2.3", "0x7f.0.0.1"} {
		if ValidHost(host) {
			t.Fatalf("%q must not be accepted as a host", host)
		}
	}
}

func TestParseAcceptsOnlyKnownActions(t *testing.T) {
	const host = "example.com"
	ok := []string{
		`{"action":"open","url":"https://example.com/a?b=c"}`,
		`{"action":"open","url":"http://example.com:8080/"}`,
		`{"action":"snapshot"}`,
		`{"action":"click","ref":"@e1"}`,
		`{"action":"fill","ref":"@e12","text":"hello 你好"}`,
		`{"action":"press","key":"Enter"}`,
		`{"action":"scroll","direction":"up"}`,
		`{"action":"back"}`,
	}
	for _, raw := range ok {
		if _, err := parse(host, raw); err != nil {
			t.Fatalf("%s: %v", raw, err)
		}
	}
	denied := []string{
		`{"action":"open","url":"https://other.com/"}`,
		`{"action":"open","url":"file:///etc/passwd"}`,
		`{"action":"open","url":"javascript:alert(1)"}`,
		`{"action":"open","url":"https://user:pass@example.com/"}`,
		`{"action":"open","url":"https://example.com/","extra":"x"}`,
		`{"action":"click","ref":"button"}`,
		`{"action":"click","ref":"@e0"}`,
		`{"action":"fill","ref":"@e2"}`,
		`{"action":"fill","ref":"@e2","text":"` + strings.Repeat("a", 1025) + `"}`,
		`{"action":"press","key":"F5"}`,
		`{"action":"scroll","direction":"left"}`,
		`{"action":"eval","script":"1+1"}`,
		`{"action":"snapshot","depth":12}`,
		`not json`,
	}
	for _, raw := range denied {
		if _, err := parse(host, raw); !errors.Is(err, ErrDenied) {
			t.Fatalf("%s must be denied, got %v", raw, err)
		}
	}
	if _, err := parse("bad host", `{"action":"snapshot"}`); !errors.Is(err, ErrDenied) {
		t.Fatal("an invalid grant is denied")
	}
}

// The proxy is the session's only network path: it forwards the granted host
// and refuses every other one, whatever name the page uses.
func TestProxyForwardsOnlyTheGrantedHost(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("upstream"))
	}))
	defer upstream.Close()
	port := strings.TrimPrefix(upstream.URL, "http://127.0.0.1:")

	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	go allowOnly(l, "127.0.0.1")

	request := func(target string) string {
		t.Helper()
		conn, err := net.Dial("tcp", l.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		_, _ = conn.Write([]byte("CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n\r\n"))
		buf := make([]byte, 64)
		n, _ := conn.Read(buf)
		return string(buf[:n])
	}
	if reply := request("127.0.0.1:" + port); !strings.Contains(reply, "200") {
		t.Fatalf("the granted host is reachable: %q", reply)
	}
	for _, target := range []string{"localhost:" + port, "example.com:443", "127.0.0.1.nip.io:" + port} {
		if reply := request(target); !strings.Contains(reply, "403") {
			t.Fatalf("%s must be refused: %q", target, reply)
		}
	}
}
