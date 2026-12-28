package host

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// The action schema lives in the browser package. The host keeps the grant:
// a session may only ever name the host the user approved.
func TestBrowserGrant(t *testing.T) {
	for _, d := range []string{"", "*", "https://example.org", "-option", "localhost:80", "a,b", "example.org/path", "a..b", "host\nexample.org"} {
		if validDomain(d) {
			t.Fatal("invalid domain accepted")
		}
	}
	tool := tools{job: job{rights: access{browser: "example.org"}}}
	defer tool.close()
	if status, _ := tool.browser(t.Context(), "other.org", `{"action":"snapshot"}`); status != "denied" {
		t.Fatal("a session left the granted host")
	}
	if status, _ := tool.browser(t.Context(), "example.org", `{"action":"snapshot"}`); status == "ok" {
		t.Fatal("an action before open succeeded")
	}
}
func TestPrivateProfile(t *testing.T) {
	root := t.TempDir()
	p := filepath.Join(root, ".kipivo", "test")
	if err := ensureProfile(p); err != nil {
		t.Fatal(err)
	}
	for _, folder := range []string{root, p, filepath.Dir(p)} {
		if _, err := project(folder, p); err == nil {
			t.Fatal("profile overlap allowed")
		}
	}
	other := filepath.Join(root, ".ssh")
	if os.Mkdir(other, 0700) != nil {
		t.Fatal("fixture directory")
	}
	if _, err := project(other, p); err == nil {
		t.Error("sensitive location accepted")
	}
}

func TestStoppedWorker(t *testing.T) {
	c, err := launch(t.TempDir(), []string{}, "/bin/sleep", "30")
	if err != nil {
		t.Fatal(err)
	}
	defer c.close()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	finish := c.interrupt(ctx, c.kill)
	select {
	case <-c.done:
	case <-t.Context().Done():
		t.Fatal("process not reaped")
	}
	finish()
}

func testCore(t *testing.T) string {
	t.Helper()
	if bundle := os.Getenv("TEST_BUNDLE"); bundle != "" {
		return Bundle(bundle).Core
	}
	core, err := filepath.Abs("../../apps/desktop/.cache/runtime/kipivo-core" + exeSuffix)
	if err != nil {
		t.Fatal(err)
	}
	if !executable(core) {
		t.Skip("kipivo-core helper not built yet")
	}
	return core
}

func TestCoreOutlineAndMap(t *testing.T) {
	core := testCore(t)
	root := t.TempDir()
	real, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(real, "demo.ts"), []byte("export function greet(name: string) { return name; }\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(real, ".env"), []byte("SECRET=1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(real)
	if err != nil {
		t.Fatal(err)
	}
	j := job{
		folder:  identity{path: real, info: info},
		runtime: Runtime{Core: core},
	}

	status, out := j.outline(t.Context(), "demo.ts")
	if status != "ok" || !strings.Contains(string(out), "function greet") {
		t.Fatalf("outline failed: status=%s out=%q", status, string(out))
	}
	if status, _ := j.outline(t.Context(), ".env"); status != "failed" {
		t.Fatalf("expected .env outline to fail, got %s", status)
	}
	if status, _ := j.outline(t.Context(), "--flag"); status != "invalid" {
		t.Fatalf("expected flag injection to be invalid, got %s", status)
	}

	status, mapped := j.repoMap(t.Context(), ".")
	if status != "ok" || !strings.Contains(string(mapped), "demo.ts") {
		t.Fatalf("repoMap failed: status=%s out=%q", status, string(mapped))
	}
}

func TestNativeToolContract(t *testing.T) {
	raw, err := os.ReadFile("../../tests/fixtures/desktop-tools.json")
	if err != nil {
		t.Fatal(err)
	}
	var frames []struct{ Request, Response string }
	if err = json.Unmarshal(raw, &frames); err != nil || len(frames) == 0 {
		t.Fatal("missing tool contract")
	}
	h := reviewHost(t)
	helper := filepath.Join(t.TempDir(), "tool fixture"+exeSuffix)
	build := exec.CommandContext(t.Context(), "go", "build", "-trimpath", "-buildvcs=false", "-mod=readonly", "-o", helper, "./testdata/toolfixture")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build tool fixture: %v\n%s", err, out)
	}
	tool := tools{job: job{folder: h.space.folder, runtime: Runtime{Core: helper}}}
	for i, test := range frames {
		result, err := tool.handle(t.Context(), test.Request)
		if err != nil || result != test.Response+"\n" {
			t.Fatalf("tool frame %d does not match the worker protocol", i)
		}
	}
}
