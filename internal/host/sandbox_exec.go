package host

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	sandboxCmdTimeout     = 45 * time.Second
	sandboxMaxOutputBytes = 32 << 10
)

var sandboxDeniedCommands = map[string]bool{
	"sudo": true, "su": true, "doas": true, "osascript": true,
	"ssh": true, "scp": true, "sftp": true, "curl": true, "wget": true, "nc": true,
	"rm": true, "rmdir": true, "mv": true, "chmod": true, "chown": true,
	"kill": true, "pkill": true, "killall": true, "launchctl": true,
	"defaults": true, "security": true, "diskutil": true, "dd": true, "mkfs": true,
	"sh": true, "bash": true, "zsh": true, "fish": true, "dash": true, "pwsh": true, "powershell": true,
}

var sandboxReadOnlyCommands = map[string]bool{
	"ls": true, "pwd": true, "wc": true, "head": true, "tail": true,
	"find": true, "grep": true, "rg": true, "sort": true, "uniq": true,
	"diff": true, "which": true, "uname": true, "date": true, "echo": true, "cat": true,
}

var sandboxSafeGitSubcommands = map[string]bool{
	"status": true, "log": true, "diff": true, "show": true,
	"branch": true, "rev-parse": true, "ls-files": true, "describe": true, "tag": true,
}

var sandboxSafeTestRunners = map[string]map[string]bool{
	"go":     {"test": true, "vet": true, "list": true, "version": true, "env": true},
	"cargo":  {"test": true, "check": true, "clippy": true, "--version": true},
	"bun":    {"test": true, "run": true, "--version": true},
	"npm":    {"test": true, "run": true, "--version": true},
	"pnpm":   {"test": true, "run": true, "--version": true},
	"pytest": {"-q": true, "--version": true},
}

// classifySandboxCommand returns:
// - "deny": always refused (shell interpreters, network tools, destructive OS binaries)
// - "auto": safe read-only / test command eligible for automatic offline Seatbelt execution
// - "confirm": requires explicit workspace write grant or user confirmation
func classifySandboxCommand(cmd string, args []string) string {
	base := strings.ToLower(filepath.Base(strings.TrimSpace(cmd)))
	if base == "" || strings.ContainsAny(base, "\x00\r\n/\\") || sandboxDeniedCommands[base] {
		return "deny"
	}
	for _, a := range args {
		if strings.ContainsAny(a, "\x00\r\n") {
			return "deny"
		}
	}
	if sandboxReadOnlyCommands[base] {
		return "auto"
	}
	if base == "git" && len(args) > 0 && sandboxSafeGitSubcommands[args[0]] {
		return "auto"
	}
	if subs, ok := sandboxSafeTestRunners[base]; ok {
		if len(args) == 0 && base == "pytest" {
			return "auto"
		}
		if len(args) > 0 && subs[args[0]] {
			if (base == "bun" || base == "npm" || base == "pnpm") && args[0] == "run" {
				if len(args) >= 2 && (args[1] == "test" || args[1] == "typecheck" || args[1] == "lint" || args[1] == "check") {
					return "auto"
				}
				return "confirm"
			}
			return "auto"
		}
	}
	return "confirm"
}

func (t *tools) canRunSandboxCommand() bool {
	return !t.job.background && sandboxAvailable && executable(t.job.runtime.Core) && t.job.folder.valid()
}

func (t *tools) runSandboxCommand(ctx context.Context, raw json.RawMessage) (string, error) {
	if !t.canRunSandboxCommand() {
		return "", errAccess
	}
	var in struct {
		Command string   `json:"command"`
		Args    []string `json:"args"`
		Cwd     string   `json:"cwd"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return "", errInvalid
	}
	cmdName := strings.TrimSpace(in.Command)
	if cmdName == "" || len(in.Args) > 64 {
		return "", errInvalid
	}

	verdict := classifySandboxCommand(cmdName, in.Args)
	if verdict == "deny" {
		return "", errors.New("command blocked by sandbox policy")
	}
	allowWrite := t.job.rights.write
	if verdict == "confirm" && !allowWrite {
		if t.job.dialogs.Confirm == nil {
			return "", errAccess
		}
		summary := cmdName
		if len(in.Args) > 0 {
			summary += " " + strings.Join(in.Args, " ")
		}
		if !t.job.dialogs.Confirm(ctx, "shell", t.job.locale, t.job.folder.path, summary) {
			return "", errAccess
		}
	}

	// Resolve executable path cleanly.
	resolved, err := exec.LookPath(cmdName)
	if err != nil {
		for _, dir := range t.job.commandSearchDirs {
			candidate := filepath.Join(dir, cmdName)
			if executable(candidate) {
				resolved = candidate
				err = nil
				break
			}
		}
		if err != nil {
			return "", errors.New("command not found: " + cmdName)
		}
	}

	cwd := t.job.folder.path
	if rel := strings.TrimSpace(in.Cwd); rel != "" && rel != "." {
		if !visibleFileName(rel) {
			return "", errInvalid
		}
		cwd = filepath.Join(t.job.folder.path, filepath.FromSlash(rel))
	}

	scratch, err := os.MkdirTemp("", "kipivo-sandbox-*")
	if err != nil {
		return "", errRuntime
	}
	defer os.RemoveAll(scratch)
	if resolvedScratch, serr := filepath.EvalSymlinks(scratch); serr == nil {
		scratch = resolvedScratch
	}

	execArgs := []string{"exec", "--root", t.job.folder.path, "--cwd", cwd, "--scratch", scratch}
	for _, roDir := range sandboxToolchainReadDirs(cmdName, resolved) {
		execArgs = append(execArgs, "--allow-read", roDir)
	}
	if allowWrite {
		execArgs = append(execArgs, "--allow-write")
	}
	execArgs = append(execArgs, "--", resolved)
	execArgs = append(execArgs, in.Args...)

	runCtx, cancel := context.WithTimeout(ctx, sandboxCmdTimeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, t.job.runtime.Core, execArgs...)
	cmd.Dir = cwd
	cmd.Env = append(os.Environ(),
		"TMPDIR="+scratch,
		"GOCACHE="+filepath.Join(scratch, "gocache"),
		"CARGO_TARGET_DIR="+filepath.Join(scratch, "cargo-target"),
	)
	var outBuf bytes.Buffer
	cmd.Stdout = &boundedWriter{buf: &outBuf, max: sandboxMaxOutputBytes}
	cmd.Stderr = &boundedWriter{buf: &outBuf, max: sandboxMaxOutputBytes}

	runErr := cmd.Run()
	exitCode := 0
	if runErr != nil {
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else if runCtx.Err() != nil {
			return "", errors.New("sandbox command timed out")
		} else {
			return "", runErr
		}
	}

	payload, _ := json.Marshal(map[string]any{
		"exit_code": exitCode,
		"sandboxed": true,
		"output":    outBuf.String(),
	})
	return string(payload), nil
}

// sandboxToolchainReadDirs returns narrow, strictly read-only toolchain
// directories needed by version-manager-installed binaries (mise, asdf,
// rustup, bun, nvm, etc.) to read their own standard libraries inside Seatbelt.
func sandboxToolchainReadDirs(cmdName, resolved string) []string {
	home, _ := os.UserHomeDir()
	if home != "" {
		if realHome, err := filepath.EvalSymlinks(home); err == nil {
			home = realHome
		}
		home = filepath.Clean(home)
	}

	seen := make(map[string]bool)
	var out []string
	add := func(dir string) {
		if len(out) >= 8 || strings.TrimSpace(dir) == "" {
			return
		}
		real, err := filepath.EvalSymlinks(dir)
		if err != nil {
			return
		}
		real = filepath.Clean(real)
		info, err := os.Stat(real)
		if err != nil || !info.IsDir() {
			return
		}
		// Already allowed by Seatbelt defaults.
		for _, prefix := range []string{"/usr", "/bin", "/sbin", "/System", "/Library", "/opt/homebrew"} {
			if real == prefix || strings.HasPrefix(real, prefix+"/") {
				return
			}
		}
		// Never grant broad root/home directories.
		if real == "/" || real == "/Users" || (home != "" && (real == home ||
			real == filepath.Join(home, ".local") ||
			real == filepath.Join(home, ".local", "share") ||
			real == filepath.Join(home, ".config"))) {
			return
		}
		if seen[real] {
			return
		}
		seen[real] = true
		out = append(out, real)
	}

	if realExe, err := filepath.EvalSymlinks(resolved); err == nil {
		binDir := filepath.Dir(realExe)
		if filepath.Base(binDir) == "bin" {
			add(filepath.Dir(binDir))
		} else {
			add(binDir)
		}
	}

	switch strings.ToLower(filepath.Base(strings.TrimSpace(cmdName))) {
	case "go":
		add(os.Getenv("GOROOT"))
		if modCache := strings.TrimSpace(os.Getenv("GOMODCACHE")); modCache != "" {
			add(modCache)
		} else if home != "" {
			add(filepath.Join(home, "go", "pkg", "mod"))
		}
	case "cargo":
		if home != "" {
			add(filepath.Join(home, ".rustup", "toolchains"))
			add(filepath.Join(home, ".cargo", "registry"))
		}
	}
	return out
}

type boundedWriter struct {
	buf       *bytes.Buffer
	max       int
	truncated bool
}

func (w *boundedWriter) Write(p []byte) (int, error) {
	rem := w.max - w.buf.Len()
	if rem > 0 {
		if len(p) > rem {
			_, _ = w.buf.Write(p[:rem])
			if !w.truncated {
				_, _ = w.buf.WriteString("\n[output truncated]")
				w.truncated = true
			}
		} else {
			_, _ = w.buf.Write(p)
		}
	}
	return len(p), nil
}
