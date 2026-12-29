package command

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf8"
)

const (
	MaxExtraDirs = 16
	MaxDirLength = 512
)

// Scope selects which search directories are consulted.
type Scope int

const (
	// ScopeExec covers directories used to discover and run external tools
	// such as Codex, Pi CLI and ACP adapters.
	ScopeExec Scope = iota
	// ScopeLookup extends ScopeExec with common language-ecosystem bin
	// directories for metadata-only command checks. Never pass ScopeLookup
	// directories to a subprocess PATH.
	ScopeLookup
)

func dirKey(dir string) string {
	if runtime.GOOS == "windows" {
		return strings.ToLower(dir)
	}
	return dir
}

// validDir rejects relative paths, network/UNC shares, control characters and
// project-local node_modules/.bin directories.
func validDir(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > MaxDirLength || !utf8.ValidString(trimmed) {
		return "", false
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return "", false
		}
	}
	if strings.HasPrefix(filepath.ToSlash(trimmed), "//") || strings.HasPrefix(trimmed, `\\`) {
		return "", false
	}
	clean := filepath.Clean(trimmed)
	if !filepath.IsAbs(clean) {
		return "", false
	}
	if strings.EqualFold(filepath.Base(clean), ".bin") &&
		strings.EqualFold(filepath.Base(filepath.Dir(clean)), "node_modules") {
		return "", false
	}
	return clean, true
}

// expandTilde resolves a leading "~/" (or "~\" on Windows) against the user's
// home directory. Bare "~", "~otheruser/..." and "~//..." are rejected.
func expandTilde(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if !strings.HasPrefix(trimmed, "~") {
		return trimmed, true
	}
	if len(trimmed) < 2 || (trimmed[1] != '/' && (runtime.GOOS != "windows" || trimmed[1] != '\\')) {
		return "", false
	}
	rest := trimmed[2:]
	if strings.HasPrefix(rest, "/") || strings.HasPrefix(rest, `\`) {
		return "", false
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return "", false
	}
	return filepath.Join(home, rest), true
}

// NormalizeExtraDirs validates, cleans and deduplicates user-configured search
// directories. Leading "~/" is expanded against the user's home directory.
// It returns false if any entry is invalid or the deduplicated list exceeds
// MaxExtraDirs.
func NormalizeExtraDirs(dirs []string) ([]string, bool) {
	if len(dirs) == 0 {
		return nil, true
	}
	if len(dirs) > MaxExtraDirs*4 {
		return nil, false
	}
	seen := make(map[string]bool, len(dirs))
	out := make([]string, 0, min(len(dirs), MaxExtraDirs))
	for _, raw := range dirs {
		expanded, ok := expandTilde(raw)
		if !ok {
			return nil, false
		}
		clean, ok := validDir(expanded)
		if !ok {
			return nil, false
		}
		key := dirKey(clean)
		if seen[key] {
			continue
		}
		seen[key] = true
		if len(out) >= MaxExtraDirs {
			return nil, false
		}
		out = append(out, clean)
	}
	if len(out) == 0 {
		return nil, true
	}
	return out, true
}

func dedupeDirs(dirs []string) []string {
	seen := make(map[string]bool, len(dirs))
	out := make([]string, 0, len(dirs))
	for _, raw := range dirs {
		clean, ok := validDir(raw)
		if !ok {
			continue
		}
		key := dirKey(clean)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, clean)
	}
	return out
}

func userLookupOnlySubdirs() []string {
	return []string{".cargo/bin", "go/bin"}
}
