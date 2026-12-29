//go:build windows

// Adapted from Alma (`server-go/internal/winpath/now_windows.go`, MIT License,
// Copyright (c) 2025-2026 yetone, commit 83a9c6d29).
package host

import (
	"strings"

	"golang.org/x/sys/windows"

	cmdresolve "kipivo/internal/command"
)

func init() {
	cmdresolve.SetLiveWindowsPATH(windowsLivePATH)
}

// windowsLivePATH reads the current user+system PATH from the Windows process
// token environment so tools installed while the desktop app is already
// running are discovered without a restart.
func windowsLivePATH() string {
	var token windows.Token
	if windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY|windows.TOKEN_DUPLICATE, &token) != nil {
		return ""
	}
	defer token.Close()
	env, err := token.Environ(false)
	if err != nil {
		return ""
	}
	for _, kv := range env {
		if k, v, _ := strings.Cut(kv, "="); strings.EqualFold(k, "path") {
			return v
		}
	}
	return ""
}
