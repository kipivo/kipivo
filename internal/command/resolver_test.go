package command

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func exeName(name string) string {
	if runtime.GOOS == "windows" {
		return name + ".exe"
	}
	return name
}

func TestNormalizeExtraDirs(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	dirA := t.TempDir()
	dirB := t.TempDir()
	tildeBin := filepath.Join(home, ".my-tools", "bin")
	got, ok := NormalizeExtraDirs([]string{" " + dirA + " ", dirB, "~/.my-tools/bin", dirA + string(filepath.Separator)})
	if !ok || !slices.Equal(got, []string{filepath.Clean(dirA), filepath.Clean(dirB), tildeBin}) {
		t.Fatalf("unexpected normalized dirs: ok=%v got=%v", ok, got)
	}
	if got, ok := NormalizeExtraDirs(nil); !ok || len(got) != 0 {
		t.Fatalf("empty extra dirs failed: ok=%v got=%v", ok, got)
	}

	nmBin := filepath.Join(dirA, "node_modules", ".bin")
	for _, bad := range []string{
		"",
		"   ",
		"~",
		"~other/bin",
		"~//server/share",
		"relative/bin",
		"./bin",
		"//server/share/bin",
		`\\server\share\bin`,
		nmBin,
		dirA + "\x00bad",
		dirA + "\nbad",
		strings.Repeat("a", MaxDirLength+1),
	} {
		if _, ok := NormalizeExtraDirs([]string{bad}); ok {
			t.Errorf("accepted invalid dir %q", bad)
		}
	}

	tooMany := make([]string, MaxExtraDirs+1)
	for i := range tooMany {
		tooMany[i] = filepath.Join(dirA, "d", string(rune('a'+i)))
	}
	if _, ok := NormalizeExtraDirs(tooMany); ok {
		t.Error("accepted more than MaxExtraDirs")
	}
	// Duplicates at the cap should still normalize cleanly.
	withDupAtCap := append(slices.Clone(tooMany[:MaxExtraDirs]), tooMany[0])
	if got, ok := NormalizeExtraDirs(withDupAtCap); !ok || len(got) != MaxExtraDirs {
		t.Fatalf("duplicate at MaxExtraDirs rejected: ok=%v len=%d", ok, len(got))
	}
}

func TestSearchDirsPriorityScopeAndDedupe(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)

	pathDir := filepath.Join(home, "from-path")
	customDir := filepath.Join(home, "from-custom")
	nmBin := filepath.Join(home, "proj", "node_modules", ".bin")
	t.Setenv("PATH", strings.Join([]string{"", ".", pathDir, nmBin, pathDir}, string(os.PathListSeparator)))

	r := NewResolver()
	execDirs := r.SearchDirs(ScopeExec, []string{customDir, pathDir})
	if len(execDirs) < 2 || execDirs[0] != pathDir || execDirs[1] != customDir {
		t.Fatalf("unexpected priority order: %v", execDirs)
	}
	cargoBin := filepath.Join(home, ".cargo", "bin")
	peBin := filepath.Join(home, ".pe-cli", "bin")
	if slices.Contains(execDirs, cargoBin) {
		t.Fatal("ScopeExec must not include lookup-only directories")
	}
	if slices.Contains(execDirs, nmBin) {
		t.Fatal("node_modules/.bin leaked into SearchDirs")
	}

	lookupDirs := r.SearchDirs(ScopeLookup, []string{customDir})
	if !slices.Contains(lookupDirs, cargoBin) {
		t.Fatal("ScopeLookup missing .cargo/bin")
	}
	if slices.Contains(lookupDirs, peBin) {
		t.Fatal("ScopeLookup must not hardcode .pe-cli/bin")
	}
}

func TestLookupBatchRedactionAndCancellation(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)

	localBin := filepath.Join(home, ".local", "bin")
	customBin := filepath.Join(home, "my-secret-tools", "bin")
	pathBin := filepath.Join(home, "private-path", "bin")
	for _, d := range []string{localBin, customBin, pathBin} {
		if err := os.MkdirAll(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", pathBin)

	writeExe := func(dir, name string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, exeName(name)), []byte("#!/bin/sh\nexit 1\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	writeExe(localBin, "pe")
	writeExe(customBin, "mytool")
	writeExe(pathBin, "frompath")

	r := NewResolver()
	matches, err := r.LookupBatch(t.Context(), []string{"pe", "mytool", "frompath", "missing-tool"}, ScopeLookup, []string{customBin})
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 4 {
		t.Fatalf("expected 4 matches, got %d", len(matches))
	}
	want := []struct {
		name  string
		found bool
		label string
	}{
		{"pe", true, "~/.local/bin/" + exeName("pe")},
		{"mytool", true, "custom"},
		{"frompath", true, "PATH"},
		{"missing-tool", false, ""},
	}
	for i, w := range want {
		m := matches[i]
		if m.Name != w.name || m.Found != w.found || m.Label != w.label {
			t.Errorf("match[%d] = %+v, want %+v", i, m, w)
		}
		if strings.Contains(m.Label, home) || strings.Contains(m.Label, "my-secret-tools") || strings.Contains(m.Label, "private-path") {
			t.Errorf("label leaked private path: %q", m.Label)
		}
	}

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := r.Lookup(ctx, "pe", ScopeLookup, nil); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
}

func TestWindowsCandidateFilenames(t *testing.T) {
	if got := windowsCandidateFilenames("python3.12", ""); !slices.Equal(got, []string{"python3.12.com", "python3.12.exe", "python3.12.bat", "python3.12.cmd"}) {
		t.Fatalf("default PATHEXT failed: %v", got)
	}
	if got := windowsCandidateFilenames("codex", ".CMD;.EXE;bat;.cmd"); !slices.Equal(got, []string{"codex.cmd", "codex.exe", "codex.bat"}) {
		t.Fatalf("custom PATHEXT failed: %v", got)
	}
	for _, name := range []string{"pe.exe", "pe.COM", "pe.cmd", "pe.BAT"} {
		if got := windowsCandidateFilenames(name, ""); !slices.Equal(got, []string{name}) {
			t.Fatalf("existing extension duplicated for %q: %v", name, got)
		}
	}
	if !matchesWindowsCommandName("codex-acp.CMD", "codex-acp", ".EXE;.CMD") || matchesWindowsCommandName("other.cmd", "codex-acp", ".EXE;.CMD") {
		t.Fatal("matchesWindowsCommandName failed")
	}
}

func TestResolverCacheAndConcurrency(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("PATH", "")

	now := time.Now()
	var mu sync.Mutex
	r := &Resolver{now: func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}}

	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = r.SearchDirs(ScopeLookup, nil)
		}()
	}
	wg.Wait()

	mu.Lock()
	now = now.Add(dynamicDirCacheTTL + time.Second)
	mu.Unlock()
	_ = r.SearchDirs(ScopeExec, nil)
}
