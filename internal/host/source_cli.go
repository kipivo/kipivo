package host

import (
	"context"
	"os"
	"path/filepath"
	"strings"

	cmdresolve "kipivo/internal/command"
)

func toolSearchDirs(extra ...[]string) []string {
	var custom []string
	if len(extra) > 0 {
		custom = extra[0]
	}
	return cmdresolve.DefaultResolver.SearchDirs(cmdresolve.ScopeExec, custom)
}

func findTool(dirs []string, name string) identity {
	var found identity
	_, _ = cmdresolve.LookupInDirsMatching(context.Background(), dirs, name, func(path string) bool {
		if candidate := external(path); candidate.path != "" {
			found = candidate
			return true
		}
		return false
	})
	return found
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
	paths = append(paths, toolSearchDirs(j.commandSearchDirs)...)
	env := []string{"PATH=" + strings.Join(paths, string(os.PathListSeparator)), "NO_COLOR=1"}
	for _, key := range []string{"HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "USER", "SHELL", "LOGNAME", "LANG", "TMPDIR", "LC_ALL", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"} {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	return env
}
