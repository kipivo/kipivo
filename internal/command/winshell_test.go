package command

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveWindowsShell(t *testing.T) {
	gitDir := filepath.Join("/fake", "Git", "cmd")
	gitExe := filepath.Join(gitDir, "git.exe")
	bashExe := filepath.Join("/fake", "Git", "bin", "bash.exe")
	pwshDir := filepath.Join("/fake", "PowerShell", "7")
	pwshExe := filepath.Join(pwshDir, "pwsh.exe")

	env := func(k string) string {
		if k == "PATH" {
			return gitDir + string(os.PathListSeparator) + pwshDir
		}
		return ""
	}
	files := map[string]bool{
		gitExe:  true,
		bashExe: true,
		pwshExe: true,
	}
	exists := func(p string) bool { return files[p] }

	// auto prefers Git Bash when present.
	info := ResolveWindowsShell("auto", env, exists)
	if info.Type != "bash" || info.Path != bashExe {
		t.Fatalf("auto resolved to %+v, want bash at %q", info, bashExe)
	}

	// powershell preference selects pwsh.exe over legacy powershell.exe.
	ps := ResolveWindowsShell("powershell", env, exists)
	if ps.Type != "powershell" || ps.Path != pwshExe || !IsPowerShell7(ps.Path) {
		t.Fatalf("powershell resolved to %+v, want pwsh at %q", ps, pwshExe)
	}

	// When neither Git Bash nor pwsh exists, falls back to powershell.exe.
	legacy := ResolveWindowsShell("auto", func(string) string { return "" }, func(string) bool { return false })
	if legacy.Type != "powershell" || legacy.Path != "powershell.exe" || IsPowerShell7(legacy.Path) {
		t.Fatalf("fallback resolved to %+v, want legacy powershell.exe", legacy)
	}
}
