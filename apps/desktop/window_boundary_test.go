package main

import (
	"os/exec"
	"strings"
	"testing"
)

func assertPureStdlib(t *testing.T, pkg string, imports []string) {
	t.Helper()
	for _, dep := range imports {
		root, _, _ := strings.Cut(dep, "/")
		if strings.Contains(root, ".") || root == "kipivo" || root == "os" || root == "syscall" || root == "net" {
			t.Errorf("%s must stay pure standard library without processes, networking or adapters: %s", pkg, dep)
		}
	}
}

func assertPureUI(t *testing.T, imports []string) {
	t.Helper()
	for _, dep := range imports {
		root, _, _ := strings.Cut(dep, "/")
		if dep == "github.com/egoist/mygo" || (strings.HasPrefix(dep, "github.com/egoist/mygo/") && dep != "github.com/egoist/mygo/ui" && dep != "github.com/egoist/mygo/style") {
			t.Errorf("internal/ui may import only mygo/ui and mygo/style, not %s", dep)
		}
		if strings.HasPrefix(dep, "kipivo/internal/host") || root == "os" || root == "syscall" || root == "net" {
			t.Errorf("internal/ui must remain a pure view package independent of host state, processes and networking: %s", dep)
		}
	}
}

func assertIsolatedBrowser(t *testing.T, imports []string) {
	t.Helper()
	for _, dep := range imports {
		if strings.HasPrefix(dep, "kipivo/internal/") || strings.HasPrefix(dep, "github.com/egoist/mygo") {
			t.Errorf("internal/browser must not depend on internal host/window packages or the WebView runtime: %s", dep)
		}
	}
}

// The WebView runtime stays behind internal/window, so it can be replaced
// without touching host logic, the IPC surface or the page. bridgeprobe is a
// fixture for the runtime's raw transport, which that package deliberately
// does not expose.
func TestRuntimeStaysBehindWindowPackage(t *testing.T) {
	out, err := exec.Command("go", "list", "-trimpath", "-buildvcs=false", "-f", `{{.ImportPath}}|{{join .Imports " "}}`, "kipivo/apps/desktop/...", "kipivo/internal/...", "kipivo/locales/...").Output()
	if err != nil {
		t.Fatalf("package list unavailable: %v", err)
	}
	allowedRuntime := map[string]bool{
		"kipivo/internal/window":              true,
		"kipivo/apps/desktop/cmd/bridgeprobe": true,
	}
	required := map[string]bool{
		"kipivo/internal/agent":   false,
		"kipivo/internal/client":  false,
		"kipivo/internal/corews":  false,
		"kipivo/internal/browser": false,
		"kipivo/internal/i18n":    false,
		"kipivo/internal/ui":      false,
		"kipivo/locales":          false,
	}

	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		name, rawImports, ok := strings.Cut(line, "|")
		if !ok {
			t.Fatalf("unexpected package line %q", line)
		}
		imports := strings.Fields(rawImports)
		for _, dep := range imports {
			if dep == "kipivo/internal/testcore" {
				t.Errorf("%s must never build a Rust helper at runtime", name)
			}
			if dep == "kipivo/locales" && name != "kipivo/internal/i18n" {
				t.Errorf("%s must use the typed internal/i18n catalog", name)
			}
		}
		switch name {
		case "kipivo/locales":
			required[name] = true
			if rawImports != "embed" {
				t.Errorf("the native catalog files must only depend on embed: %s", rawImports)
			}
		case "kipivo/internal/i18n":
			required[name] = true
			for _, dep := range imports {
				switch dep {
				case "kipivo/locales", "encoding/json", "strings", "golang.org/x/text/language":
				default:
					t.Errorf("the embedded catalog must be independent of the host and system settings: %s", dep)
				}
			}
		case "kipivo/internal/corews":
			required[name] = true
			for _, dep := range imports {
				if strings.HasPrefix(dep, "kipivo/internal/") || strings.HasPrefix(dep, "github.com/egoist/mygo") {
					t.Errorf("corews must remain an isolated broker transport independent of host/window: %s", dep)
				}
			}
		case "kipivo/internal/client":
			required[name] = true
			for _, dep := range imports {
				if strings.Contains(dep, ".") || strings.HasPrefix(dep, "kipivo/") && dep != "kipivo/internal/host" || dep == "os" || dep == "os/exec" || dep == "syscall" || strings.HasPrefix(dep, "net") {
					t.Errorf("client must route provider, file and service access through host: %s", dep)
				}
			}
		case "kipivo/internal/agent":
			required[name] = true
			assertPureStdlib(t, name, imports)
		case "kipivo/internal/ui":
			required[name] = true
			assertPureUI(t, imports)
		case "kipivo/internal/browser":
			required[name] = true
			assertIsolatedBrowser(t, imports)
		default:
			if strings.Contains(rawImports, "github.com/egoist/mygo") && !allowedRuntime[name] {
				t.Errorf("%s imports the WebView runtime directly", name)
			}
		}
	}
	for pkg, seen := range required {
		if !seen {
			t.Errorf("missing required package %s", pkg)
		}
	}
}
