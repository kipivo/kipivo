//go:build windows

package command

import (
	"os"
	"path/filepath"
)

func platformUserExecSubdirs() []string {
	return []string{
		".local/share/mise/shims",
		".bun/bin",
		".local/bin",
		".pi/agent/bin",
		"scoop/shims",
	}
}

func platformDynamicUserDirs(_ string) []string {
	var dirs []string
	if localAppData := os.Getenv("LOCALAPPDATA"); localAppData != "" {
		dirs = append(dirs, filepath.Join(localAppData, "pnpm"))
	}
	if appData := os.Getenv("APPDATA"); appData != "" {
		dirs = append(dirs, filepath.Join(appData, "npm"))
	}
	return dirs
}

func platformSystemDirs() []string {
	return nil
}

func candidateFilenames(name string) []string {
	return windowsCandidateFilenames(name, os.Getenv("PATHEXT"))
}

func isExecutable(info os.FileInfo) bool {
	return info.Mode().IsRegular()
}
