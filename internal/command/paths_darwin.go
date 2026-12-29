//go:build darwin

package command

import (
	"os"
	"path/filepath"
	"slices"
)

func platformUserExecSubdirs() []string {
	return []string{
		".local/share/mise/shims",
		".bun/bin",
		".local/bin",
		"Library/pnpm",
		".pi/agent/bin",
		".npm-global/bin",
	}
}

func platformDynamicUserDirs(home string) []string {
	nodes, _ := filepath.Glob(filepath.Join(home, ".nvm/versions/node/*/bin"))
	slices.Reverse(nodes)
	return nodes
}

func platformSystemDirs() []string {
	return []string{"/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"}
}

func candidateFilenames(name string) []string {
	return []string{name}
}

func isExecutable(info os.FileInfo) bool {
	return info.Mode().IsRegular() && info.Mode().Perm()&0111 != 0
}
