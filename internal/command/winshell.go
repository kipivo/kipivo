// Windows shell discovery (Git Bash, PowerShell 7+, Windows PowerShell 5.1).
//
// Adapted from Alma (`server-go/internal/winshell/winshell.go`, MIT License,
// Copyright (c) 2025-2026 yetone, commit 83a9c6d29).
package command

import (
	"os"
	"path/filepath"
	"strings"
)

// WindowsShellInfo describes a resolved Windows command shell.
type WindowsShellInfo struct {
	Path string
	Args []string
	Type string // "bash" or "powershell"
}

const (
	pwshExeName = "pwsh.exe"
	legacyPSExe = "powershell.exe"
)

// NormalizeWindowsShellPref normalizes a user shell preference to
// "powershell", "gitbash", or "auto".
func NormalizeWindowsShellPref(pref string) string {
	switch strings.ToLower(strings.TrimSpace(pref)) {
	case "powershell":
		return "powershell"
	case "gitbash":
		return "gitbash"
	default:
		return "auto"
	}
}

func envPathDirs(env func(string) string) []string {
	var out []string
	for _, d := range strings.Split(env("PATH"), string(os.PathListSeparator)) {
		if d != "" {
			out = append(out, d)
		}
	}
	return out
}

func fallbackStr(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// WindowsGitBashPath locates Git Bash (`bin\bash.exe` beside `git.exe`/`git.cmd`
// on PATH, or standard install folders). Returns "" if not found.
func WindowsGitBashPath(env func(string) string, exists func(string) bool) string {
	for _, dir := range envPathDirs(env) {
		for _, name := range []string{"git.exe", "git.cmd"} {
			gitPath := filepath.Join(dir, name)
			if !exists(gitPath) {
				continue
			}
			bash := filepath.Join(filepath.Dir(filepath.Dir(gitPath)), "bin", "bash.exe")
			if exists(bash) {
				return bash
			}
		}
	}
	for _, p := range []string{
		filepath.Join(fallbackStr(env("ProgramFiles"), `C:\Program Files`), "Git", "bin", "bash.exe"),
		filepath.Join(fallbackStr(env("ProgramFiles(x86)"), `C:\Program Files (x86)`), "Git", "bin", "bash.exe"),
		filepath.Join(env("LOCALAPPDATA"), "Programs", "Git", "bin", "bash.exe"),
		`C:\Program Files\Git\bin\bash.exe`,
		`C:\Program Files (x86)\Git\bin\bash.exe`,
	} {
		if p != "" && exists(p) {
			return p
		}
	}
	return ""
}

// WindowsPowerShellPath prefers pwsh.exe (PowerShell 7+) on PATH or standard
// install folders, falling back to Windows PowerShell 5.1 (powershell.exe).
func WindowsPowerShellPath(env func(string) string, exists func(string) bool) string {
	for _, dir := range envPathDirs(env) {
		if c := filepath.Join(dir, pwshExeName); exists(c) {
			return c
		}
	}
	pf := fallbackStr(env("ProgramFiles"), `C:\Program Files`)
	for _, p := range []string{
		filepath.Join(pf, "PowerShell", "7", pwshExeName),
		filepath.Join(pf, "PowerShell", "7-preview", pwshExeName),
		filepath.Join(fallbackStr(env("ProgramFiles(x86)"), `C:\Program Files (x86)`), "PowerShell", "7", pwshExeName),
		filepath.Join(env("LOCALAPPDATA"), "Microsoft", "WindowsApps", pwshExeName),
	} {
		if p != "" && exists(p) {
			return p
		}
	}
	return legacyPSExe
}

// IsPowerShell7 reports whether shellPath refers to pwsh.exe.
func IsPowerShell7(shellPath string) bool {
	return strings.EqualFold(filepath.Base(shellPath), pwshExeName)
}

// ResolveWindowsShell resolves the Windows shell for pref ("auto", "gitbash",
// or "powershell").
func ResolveWindowsShell(pref string, env func(string) string, exists func(string) bool) WindowsShellInfo {
	ps := WindowsShellInfo{
		Path: WindowsPowerShellPath(env, exists),
		Args: []string{"-Command"},
		Type: "powershell",
	}
	if NormalizeWindowsShellPref(pref) == "powershell" {
		return ps
	}
	if bash := WindowsGitBashPath(env, exists); bash != "" {
		return WindowsShellInfo{
			Path: bash,
			Args: []string{"-l", "-c"},
			Type: "bash",
		}
	}
	return ps
}
