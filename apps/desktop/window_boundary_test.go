package main

import (
	"os/exec"
	"slices"
	"strings"
	"testing"
)

// A session, calendar rule or view can use its named collaborators, but cannot
// reach files, processes, the network or other desktop services directly.
func assertRestrictedImports(t *testing.T, pkg string, imports []string, allowed ...string) {
	t.Helper()
	for _, dep := range imports {
		if slices.Contains(allowed, dep) {
			continue
		}
		root, _, _ := strings.Cut(dep, "/")
		if strings.Contains(root, ".") || root == "kipivo" || root == "os" || root == "syscall" || root == "net" {
			t.Errorf("%s must not access services or system resources through %s", pkg, dep)
		}
	}
}

func assertTerminalImports(t *testing.T, imports []string) {
	t.Helper()
	for _, dep := range imports {
		switch dep {
		case "github.com/creack/pty", "golang.org/x/sys/unix", "golang.org/x/sys/windows":
			continue
		}
		root, _, _ := strings.Cut(dep, "/")
		if root == "kipivo" || root == "net" || strings.Contains(root, ".") {
			t.Errorf("internal/terminal must only depend on the standard library and local PTY drivers: %s", dep)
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
	required := map[string]bool{
		"kipivo/internal/agent":    true,
		"kipivo/internal/browser":  true,
		"kipivo/internal/command":  true,
		"kipivo/internal/corews":   true,
		"kipivo/internal/desktop":  true,
		"kipivo/internal/host":     true,
		"kipivo/internal/i18n":     true,
		"kipivo/internal/nativeui": true,
		"kipivo/internal/schedule": true,
		"kipivo/internal/terminal": true,
		"kipivo/internal/window":   true,
		"kipivo/locales":           true,
	}

	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		name, rawImports, ok := strings.Cut(line, "|")
		if !ok {
			t.Fatalf("unexpected package line %q", line)
		}
		delete(required, name)
		imports := strings.Fields(rawImports)
		for _, dep := range imports {
			switch dep {
			case "kipivo/internal/testcore":
				t.Errorf("%s must never build a Rust helper at runtime", name)
			case "kipivo/locales":
				if name != "kipivo/internal/i18n" {
					t.Errorf("%s must use the typed internal/i18n catalog", name)
				}
			case "kipivo/internal/command", "kipivo/internal/schedule", "kipivo/internal/terminal":
				if name != "kipivo/internal/host" {
					t.Errorf("%s must go through host for command discovery, scheduling and terminal access, found %s", name, dep)
				}
			}
		}
		switch name {
		case "kipivo/locales":
			if rawImports != "embed" {
				t.Errorf("the native catalog files must only depend on embed: %s", rawImports)
			}
		case "kipivo/internal/i18n":
			for _, dep := range imports {
				switch dep {
				case "kipivo/locales", "encoding/json", "strings", "golang.org/x/text/language":
				default:
					t.Errorf("the embedded catalog must be independent of the host and system settings: %s", dep)
				}
			}
		case "kipivo/internal/browser", "kipivo/internal/corews":
			for _, dep := range imports {
				if strings.HasPrefix(dep, "kipivo/internal/") || strings.HasPrefix(dep, "github.com/egoist/mygo") {
					t.Errorf("%s must stay independent of desktop state and the WebView runtime: %s", name, dep)
				}
			}
		case "kipivo/internal/command":
			for _, dep := range imports {
				root, _, _ := strings.Cut(dep, "/")
				if dep == "os/exec" || root == "kipivo" || root == "net" || root == "syscall" || strings.Contains(root, ".") {
					t.Errorf("internal/command must stay metadata-only and stdlib-only, found %s", dep)
				}
			}
		case "kipivo/internal/desktop":
			assertRestrictedImports(t, name, imports, "kipivo/internal/host")
		case "kipivo/internal/agent":
			assertRestrictedImports(t, name, imports)
		case "kipivo/internal/nativeui":
			assertRestrictedImports(t, name, imports, "kipivo/internal/i18n", "github.com/egoist/mygo/ui", "github.com/egoist/mygo/style")
		case "kipivo/internal/schedule":
			assertRestrictedImports(t, name, imports, "kipivo/internal/i18n")
		case "kipivo/internal/terminal":
			assertTerminalImports(t, imports)
		case "kipivo/internal/window", "kipivo/apps/desktop/cmd/bridgeprobe":
			// Window adapter and its raw transport fixture.
		default:
			if strings.Contains(rawImports, "github.com/egoist/mygo") {
				t.Errorf("%s imports the WebView runtime directly", name)
			}
		}
	}
	for pkg := range required {
		t.Errorf("missing required package %s", pkg)
	}
}
