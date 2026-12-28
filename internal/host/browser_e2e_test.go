//go:build e2e

package host

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"

	"kipivo/internal/browser"
)

// The browser the agent drives runs in Go over the system Chrome: no bundled
// CLI, one granted host and a profile thrown away with the session. Network
// isolation is measured by the browser package's proxy test; an end-to-end
// page cannot show it, because Chrome resolves loopback names itself.
func TestIsolatedBrowser(t *testing.T) {
	if !browser.Available() {
		t.Fatal("Google Chrome or Chromium is required")
	}
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><html><body>
			<h1>Local fixture</h1>
			<button onclick="this.textContent='Verified click'">Start</button>
		</body></html>`)
	}))
	defer site.Close()

	tool := tools{job: job{rights: access{browser: "127.0.0.1"}}}
	defer tool.close()
	call := func(request string) string {
		t.Helper()
		status, data := tool.browser(t.Context(), "127.0.0.1", request)
		if status != "ok" {
			t.Fatalf("browser %s failed (%s)", request, status)
		}
		return string(data)
	}
	page := call(`{"action":"open","url":"` + site.URL + `"}`)
	if !strings.Contains(page, "Local fixture") {
		t.Fatalf("isolated page missing: %s", page)
	}
	ref := regexp.MustCompile(`button.*?ref=(e[0-9]+)`).FindStringSubmatch(page)
	if len(ref) != 2 {
		t.Fatalf("missing button: %s", page)
	}
	after := call(`{"action":"click","ref":"@` + ref[1] + `"}`)
	if !strings.Contains(after, "Verified click") {
		t.Fatalf("click not visible: %s", after)
	}
	if later := call(`{"action":"snapshot"}`); !strings.Contains(later, "Verified click") {
		t.Fatal("the snapshot does not follow the page")
	}
	if status, _ := tool.browser(t.Context(), "localhost", `{"action":"snapshot"}`); status != "denied" {
		t.Fatal("browser grant exceeded")
	}
	port := strings.TrimPrefix(site.URL, "http://127.0.0.1:")
	if status, _ := tool.browser(t.Context(), "127.0.0.1", `{"action":"open","url":"http://localhost:`+port+`/"}`); status != "denied" {
		t.Fatal("a page outside the granted host opened")
	}
}
