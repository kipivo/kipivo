// Windows live PATH diffing and widening for long-running desktop processes.
//
// Adapted from Alma (`server-go/internal/winpath/winpath.go`, MIT License,
// Copyright (c) 2025-2026 yetone, commit 83a9c6d29).
package command

import "strings"

func normWinPathDir(dir string) string {
	return strings.ToLower(strings.TrimRight(strings.TrimSpace(dir), `\/`))
}

// lateWindowsPathDirs returns directories present in now that cur lacks,
// preserving order and deduplicating case-insensitively with trailing slashes
// stripped.
func lateWindowsPathDirs(cur, now string) []string {
	if now == "" {
		return nil
	}
	have := map[string]bool{"": true}
	for _, d := range strings.Split(cur, ";") {
		have[normWinPathDir(d)] = true
	}
	var out []string
	for _, d := range strings.Split(now, ";") {
		if n := normWinPathDir(d); !have[n] {
			have[n] = true
			out = append(out, d)
		}
	}
	return out
}

// WidenWindowsPATH appends any directories from now that cur lacks.
func WidenWindowsPATH(cur, now string) string {
	late := lateWindowsPathDirs(cur, now)
	if len(late) == 0 {
		return cur
	}
	if cur != "" {
		late = append([]string{cur}, late...)
	}
	return strings.Join(late, ";")
}

// WidenWindowsEnvPATH widens the PATH entry (case-insensitively matched) in
// env with directories from now that it lacks.
func WidenWindowsEnvPATH(env []string, now string) []string {
	for i, kv := range env {
		k, v, _ := strings.Cut(kv, "=")
		if !strings.EqualFold(k, "path") {
			continue
		}
		wide := WidenWindowsPATH(v, now)
		if wide == v {
			return env
		}
		out := append([]string(nil), env...)
		out[i] = k + "=" + wide
		return out
	}
	return env
}
