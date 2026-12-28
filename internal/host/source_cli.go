package host

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

func userToolDirs() []string {
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return nil
	}
	var dirs []string
	for _, sub := range []string{
		".local/share/mise/shims",
		".bun/bin",
		".local/bin",
		"Library/pnpm",
		".pi/agent/bin",
		".npm-global/bin",
	} {
		dirs = append(dirs, filepath.Join(home, sub))
	}
	nodes, _ := filepath.Glob(filepath.Join(home, ".nvm/versions/node/*/bin"))
	slices.Reverse(nodes)
	return append(dirs, nodes...)
}

func toolSearchDirs() []string {
	dirs := append(filepath.SplitList(os.Getenv("PATH")), userToolDirs()...)
	if runtime.GOOS == "darwin" {
		dirs = append(dirs, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin")
	}
	return slices.DeleteFunc(dirs, func(dir string) bool {
		dir = filepath.Clean(dir)
		return !filepath.IsAbs(dir) || strings.EqualFold(filepath.Base(dir), ".bin") &&
			strings.EqualFold(filepath.Base(filepath.Dir(dir)), "node_modules")
	})
}

func findTool(dirs []string, name string) identity {
	for _, dir := range dirs {
		candidate := external(filepath.Join(dir, name+exeSuffix))
		if candidate.path != "" {
			return candidate
		}
	}
	return identity{}
}

func (f identity) trusted() bool {
	if f.info == nil || !f.valid() || !executable(f.path) {
		return false
	}
	if f.entry != "" && f.entry != f.path {
		if target, err := filepath.EvalSymlinks(f.entry); err != nil || target != f.path {
			return false
		}
	}
	info, err := os.Stat(f.path)
	return err == nil && info.ModTime() == f.info.ModTime() && info.Size() == f.info.Size()
}

// Use the CLI's own on-disk login. Do not inherit unrelated service secrets,
// project-relative PATH entries or arbitrary Node startup hooks.
func toolEnv(j job) []string {
	var paths []string
	if j.program.path != "" {
		paths = append(paths, filepath.Dir(j.program.path))
	}
	paths = append(paths, toolSearchDirs()...)
	env := []string{"PATH=" + strings.Join(paths, string(os.PathListSeparator)), "NO_COLOR=1"}
	for _, key := range []string{"HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "USER", "SHELL", "LOGNAME", "LANG", "TMPDIR", "LC_ALL", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"} {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	return env
}
