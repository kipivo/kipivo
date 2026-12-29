package command

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const dynamicDirCacheTTL = 5 * time.Second

var liveWindowsPATH atomic.Value // stores func() string

// SetLiveWindowsPATH registers an OS-provided live PATH reader for Windows
// (supplied by internal/host so internal/command stays stdlib-only).
func SetLiveWindowsPATH(fn func() string) {
	if fn == nil {
		liveWindowsPATH.Store((func() string)(nil))
		return
	}
	liveWindowsPATH.Store(fn)
}

func currentLiveWindowsPATH() string {
	if fn, ok := liveWindowsPATH.Load().(func() string); ok && fn != nil {
		return fn()
	}
	return ""
}

// Match describes a single metadata-only command lookup result.
type Match struct {
	Name  string
	Found bool
	// Path is the resolved filesystem entry for host-internal use only.
	// Never expose raw paths to a model.
	Path string
	// Label is a redacted location suitable for model-facing responses:
	// a fixed home-relative path (~/known/dir/file), "PATH", "custom", or "desktop".
	Label string
}

// Resolver performs read-only, zero-execution command discovery with a short
// TTL cache for dynamic user directories (such as NVM or Windows npm/pnpm).
type Resolver struct {
	mu           sync.Mutex
	cachedKey    string
	cachedAt     time.Time
	cachedDynDir []string
	now          func() time.Time
}

// DefaultResolver is the shared process-wide resolver.
var DefaultResolver = NewResolver()

// NewResolver creates an isolated Resolver.
func NewResolver() *Resolver {
	return &Resolver{now: time.Now}
}

func dynamicCacheKey(home string) string {
	if runtime.GOOS == "windows" {
		return home + "\x00" + os.Getenv("LOCALAPPDATA") + "\x00" + os.Getenv("APPDATA")
	}
	return home
}

func (r *Resolver) dynamicUserDirs(home string) []string {
	if home == "" {
		return nil
	}
	key := dynamicCacheKey(home)
	now := r.now()
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.cachedKey == key && now.Sub(r.cachedAt) < dynamicDirCacheTTL {
		return slices.Clone(r.cachedDynDir)
	}
	dirs := platformDynamicUserDirs(home)
	r.cachedKey = key
	r.cachedAt = now
	r.cachedDynDir = slices.Clone(dirs)
	return dirs
}

func (r *Resolver) processAndLivePathDirs() []string {
	cur := os.Getenv("PATH")
	dirs := filepath.SplitList(cur)
	if runtime.GOOS == "windows" {
		if live := currentLiveWindowsPATH(); live != "" {
			dirs = append(dirs, lateWindowsPathDirs(cur, live)...)
		}
	}
	return dirs
}

func (r *Resolver) searchDirsWithHome(scope Scope, extraDirs []string) (home string, dirs []string) {
	if h, err := os.UserHomeDir(); err == nil && filepath.IsAbs(h) {
		home = h
	}
	raw := make([]string, 0, 16)
	raw = append(raw, r.processAndLivePathDirs()...)
	raw = append(raw, extraDirs...)
	if home != "" {
		for _, sub := range platformUserExecSubdirs() {
			raw = append(raw, filepath.Join(home, filepath.FromSlash(sub)))
		}
		raw = append(raw, r.dynamicUserDirs(home)...)
		if scope == ScopeLookup {
			for _, sub := range userLookupOnlySubdirs() {
				raw = append(raw, filepath.Join(home, filepath.FromSlash(sub)))
			}
		}
	}
	raw = append(raw, platformSystemDirs()...)
	return home, dedupeDirs(raw)
}

// SearchDirs returns ordered, deduplicated and filtered directories for scope.
func (r *Resolver) SearchDirs(scope Scope, extraDirs []string) []string {
	_, dirs := r.searchDirsWithHome(scope, extraDirs)
	return dirs
}

// Lookup searches for a single bare command name without executing anything.
func (r *Resolver) Lookup(ctx context.Context, name string, scope Scope, extraDirs []string) (Match, error) {
	results, err := r.LookupBatch(ctx, []string{name}, scope, extraDirs)
	if err != nil {
		return Match{}, err
	}
	return results[0], nil
}

// LookupBatch searches for one or more bare command names using a single
// directory snapshot.
func (r *Resolver) LookupBatch(ctx context.Context, names []string, scope Scope, extraDirs []string) ([]Match, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	home, dirs := r.searchDirsWithHome(scope, extraDirs)
	pathSet := dirSet(r.processAndLivePathDirs())
	extraSet := dirSet(extraDirs)
	execSubs := platformUserExecSubdirs()
	lookupSubs := userLookupOnlySubdirs()

	matches := make([]Match, 0, len(names))
	memo := make(map[string]Match, len(names))
	for _, name := range names {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		memoKey := name
		if runtime.GOOS == "windows" {
			memoKey = strings.ToLower(name)
		}
		if prev, ok := memo[memoKey]; ok {
			prev.Name = name
			matches = append(matches, prev)
			continue
		}
		dir, file, ok, err := lookupInDirs(ctx, dirs, name)
		if err != nil {
			return nil, err
		}
		var m Match
		if !ok {
			m = Match{Name: name}
		} else {
			m = Match{
				Name:  name,
				Found: true,
				Path:  filepath.Join(dir, file),
				Label: redactLabel(home, dir, file, execSubs, lookupSubs, pathSet, extraSet),
			}
		}
		memo[memoKey] = m
		matches = append(matches, m)
	}
	return matches, nil
}

// MatchesCommandName reports whether an executable basename matches a bare
// command name on the current OS (accounting for PATHEXT on Windows).
func MatchesCommandName(filename, name string) bool {
	if runtime.GOOS != "windows" {
		return filename == name
	}
	return matchesWindowsCommandName(filename, name, os.Getenv("PATHEXT"))
}

func matchesWindowsCommandName(filename, name, pathExt string) bool {
	for _, candidate := range windowsCandidateFilenames(name, pathExt) {
		if strings.EqualFold(filename, candidate) {
			return true
		}
	}
	return false
}

// LookupInDirs searches for a bare command name strictly within dirs.
func LookupInDirs(ctx context.Context, dirs []string, name string) (string, error) {
	return LookupInDirsMatching(ctx, dirs, name, nil)
}

// LookupInDirsMatching searches for a bare command name strictly within dirs,
// returning the first executable entry accepted by accept (or any entry if
// accept is nil). This lets callers with stricter binary requirements (such as
// .exe-only external agents on Windows) skip shims and continue searching.
func LookupInDirsMatching(ctx context.Context, dirs []string, name string, accept func(path string) bool) (string, error) {
	dir, file, ok, err := lookupInDirsMatching(ctx, dedupeDirs(dirs), name, accept)
	if err != nil || !ok {
		return "", err
	}
	return filepath.Join(dir, file), nil
}

func lookupInDirs(ctx context.Context, dirs []string, name string) (dir, file string, found bool, err error) {
	return lookupInDirsMatching(ctx, dirs, name, nil)
}

func lookupInDirsMatching(ctx context.Context, dirs []string, name string, accept func(path string) bool) (dir, file string, found bool, err error) {
	candidates := candidateFilenames(name)
	for _, d := range dirs {
		if err := ctx.Err(); err != nil {
			return "", "", false, err
		}
		for _, candidate := range candidates {
			// Stat follows package-manager symlinks without reading program
			// contents. Only describe the entry, never the symlink target.
			full := filepath.Join(d, candidate)
			info, statErr := os.Stat(full)
			if statErr != nil || !isExecutable(info) {
				continue
			}
			if accept != nil && !accept(full) {
				continue
			}
			return d, candidate, true, nil
		}
	}
	return "", "", false, nil
}

func dirSet(dirs []string) map[string]bool {
	set := make(map[string]bool, len(dirs))
	for _, raw := range dirs {
		if clean, ok := validDir(raw); ok {
			set[dirKey(clean)] = true
		}
	}
	return set
}

// Arbitrary PATH or user-configured entries can contain usernames and project
// names. Only fixed, known install directories get a home-relative label.
func redactLabel(home, dir, file string, execSubs, lookupSubs []string, pathSet, extraSet map[string]bool) string {
	if home != "" {
		if rel, err := filepath.Rel(home, dir); err == nil {
			sub := filepath.ToSlash(rel)
			if slices.Contains(execSubs, sub) || slices.Contains(lookupSubs, sub) {
				return "~/" + sub + "/" + file
			}
		}
	}
	key := dirKey(dir)
	if pathSet[key] {
		return "PATH"
	}
	if extraSet[key] {
		return "custom"
	}
	return "desktop"
}

// windowsCandidateFilenames mirrors os/exec.LookPath's PATHEXT behavior on
// Windows while keeping the logic testable on every platform.
func windowsCandidateFilenames(name, pathExt string) []string {
	var exts []string
	for _, raw := range strings.Split(pathExt, ";") {
		ext := strings.TrimSpace(raw)
		if ext == "" {
			continue
		}
		if ext[0] != '.' {
			ext = "." + ext
		}
		ext = strings.ToLower(ext)
		if !slices.Contains(exts, ext) {
			exts = append(exts, ext)
		}
	}
	if len(exts) == 0 {
		exts = []string{".com", ".exe", ".bat", ".cmd"}
	}
	if existing := strings.ToLower(filepath.Ext(name)); existing != "" && slices.Contains(exts, existing) {
		return []string{name}
	}
	out := make([]string, 0, len(exts))
	for _, ext := range exts {
		out = append(out, name+ext)
	}
	return out
}
