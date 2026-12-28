//go:build e2e

package browser

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The session over a real Chrome: one granted host, refs that follow the page
// and nothing reachable through another name. The proxy test covers what the
// network refuses; Chrome resolves loopback names itself, so a page cannot
// show that here.
func TestSessionOverChrome(t *testing.T) {
	if !Available() {
		t.Skip("Google Chrome or Chromium is required")
	}
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprintf(w, `<!doctype html><html><body>
			<h1>Local fixture</h1>
			<input aria-label="Query" value="old">
			<button onclick="this.textContent='Verified click'">Start</button>
		</body></html>`)
	}))
	defer site.Close()

	s := &Session{}
	defer s.Close()
	run := func(request string) string {
		t.Helper()
		page, err := s.Run(t.Context(), "127.0.0.1", request)
		if err != nil {
			t.Fatalf("%s: %v", request, err)
		}
		return page
	}
	page := run(`{"action":"open","url":"` + site.URL + `"}`)
	if !strings.Contains(page, "Local fixture") {
		t.Fatalf("missing page: %s", page)
	}
	ref := func(label string) string {
		for _, line := range strings.Split(page, "\n") {
			if strings.Contains(line, label) && strings.Contains(line, "ref=") {
				_, name, _ := strings.Cut(line, "ref=")
				return "@" + strings.Fields(name)[0]
			}
		}
		t.Fatalf("no ref for %s in\n%s", label, page)
		return ""
	}
	clicked := run(`{"action":"click","ref":"` + ref("button") + `"}`)
	if !strings.Contains(clicked, "Verified click") {
		t.Fatalf("click not visible: %s", clicked)
	}
	filled := run(`{"action":"fill","ref":"` + ref("textbox") + `","text":"new value"}`)
	if !strings.Contains(filled, "new value") {
		t.Fatalf("fill not visible: %s", filled)
	}
	if _, err := s.Run(t.Context(), "localhost", `{"action":"snapshot"}`); err == nil {
		t.Fatal("a second host was accepted")
	}
}
