package host

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"kipivo/internal/testcore"
)

func TestClassifySandboxCommandPolicy(t *testing.T) {
	for _, tc := range []struct {
		cmd  string
		args []string
		want string
	}{
		{"ls", []string{"-la"}, "auto"},
		{"git", []string{"status"}, "auto"},
		{"git", []string{"push", "origin", "main"}, "confirm"},
		{"go", []string{"test", "./..."}, "auto"},
		{"bun", []string{"run", "typecheck"}, "auto"},
		{"bun", []string{"run", "deploy"}, "confirm"},
		{"sudo", []string{"ls"}, "deny"},
		{"sh", []string{"-c", "echo hi"}, "deny"},
		{"curl", []string{"https://example.com"}, "deny"},
		{"rm", []string{"-rf", "."}, "deny"},
	} {
		if got := classifySandboxCommand(tc.cmd, tc.args); got != tc.want {
			t.Errorf("classifySandboxCommand(%q, %v) = %q, want %q", tc.cmd, tc.args, got, tc.want)
		}
	}
}

func TestRunSandboxCommandExecutesInsideSeatbeltAndBlocksOutside(t *testing.T) {
	if !sandboxAvailable {
		t.Skip("Seatbelt sandbox only runs on macOS")
	}
	coreBin := testcore.Binary(t)
	tmp, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(tmp, "kipivo", "desktop")
	projDir := filepath.Join(tmp, "project")
	outsideFile := filepath.Join(tmp, "secret.txt")
	_ = os.MkdirAll(profile, 0o700)
	_ = os.MkdirAll(projDir, 0o700)
	_ = os.WriteFile(filepath.Join(projDir, "ok.txt"), []byte("SANDBOX_READ_OK\n"), 0o600)
	_ = os.WriteFile(outsideFile, []byte("OUTSIDE_SECRET\n"), 0o600)

	dir, err := project(projDir, profile)
	if err != nil {
		t.Fatal(err)
	}
	tool := &tools{
		job: job{
			runtime: Runtime{Profile: profile, Core: coreBin},
			folder:  dir,
		},
	}

	// Reading inside project succeeds.
	raw, err := tool.runSandboxCommand(t.Context(), json.RawMessage(`{"command":"cat","args":["ok.txt"]}`))
	if err != nil {
		t.Fatalf("sandbox cat ok.txt failed: %v", err)
	}
	var res struct {
		ExitCode  int    `json:"exit_code"`
		Sandboxed bool   `json:"sandboxed"`
		Output    string `json:"output"`
	}
	if err := json.Unmarshal([]byte(raw), &res); err != nil || res.ExitCode != 0 || !res.Sandboxed || !strings.Contains(res.Output, "SANDBOX_READ_OK") {
		t.Fatalf("unexpected sandbox output: %s", raw)
	}

	// Reading outside project is blocked by Seatbelt!
	rawOut, err := tool.runSandboxCommand(t.Context(), json.RawMessage(`{"command":"cat","args":["`+outsideFile+`"]}`))
	if err != nil {
		t.Fatalf("expected non-zero exit code from Seatbelt block, got transport err: %v", err)
	}
	var resOut struct {
		ExitCode int    `json:"exit_code"`
		Output   string `json:"output"`
	}
	if err := json.Unmarshal([]byte(rawOut), &resOut); err != nil || resOut.ExitCode == 0 || strings.Contains(resOut.Output, "OUTSIDE_SECRET") {
		t.Fatalf("Seatbelt failed to block outside file read: %s", rawOut)
	}

	// Running `go test -v ./...` inside read-only Seatbelt works even when Go is
	// installed under a version manager (mise/asdf/etc.) outside /usr and /opt/homebrew.
	_ = os.WriteFile(filepath.Join(projDir, "go.mod"), []byte("module demo\n\ngo 1.24\n"), 0o600)
	_ = os.WriteFile(filepath.Join(projDir, "sum_test.go"), []byte("package demo\n\nimport \"testing\"\n\nfunc TestSum(t *testing.T) {\n\tif 2+2 != 4 {\n\t\tt.Fatal(\"bad\")\n\t}\n}\n"), 0o600)
	rawGo, err := tool.runSandboxCommand(t.Context(), json.RawMessage(`{"command":"go","args":["test","-v","./..."]}`))
	if err != nil {
		t.Fatalf("sandbox go test failed: %v", err)
	}
	var resGo struct {
		ExitCode  int    `json:"exit_code"`
		Sandboxed bool   `json:"sandboxed"`
		Output    string `json:"output"`
	}
	if err := json.Unmarshal([]byte(rawGo), &resGo); err != nil || resGo.ExitCode != 0 || !resGo.Sandboxed || !strings.Contains(resGo.Output, "PASS: TestSum") {
		t.Fatalf("unexpected sandbox go test output: %s", rawGo)
	}
}
