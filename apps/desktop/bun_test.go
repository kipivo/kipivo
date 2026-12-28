package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// Resolve version-manager shims before switching to an isolated test home.
var resolveTestBun = sync.OnceValues(func() (string, error) {
	out, err := exec.Command("bun", "--no-env-file", "--no-install", "-p", "process.execPath").Output()
	return strings.TrimSpace(string(out)), err
})

func testBun(t *testing.T) string {
	t.Helper()
	bin, err := resolveTestBun()
	check(t, err)
	if !filepath.IsAbs(bin) {
		t.Fatal("expected an absolute Bun executable path")
	}
	return bin
}

// Keep the same extensionless command names the host discovers on disk.
// A private alias keeps spaces in the original interpreter path out of the shebang.
func bunScript(t *testing.T, source []byte) []byte {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "bun")
	check(t, os.Symlink(testBun(t), bin))
	return append([]byte("#!"+bin+" --no-env-file\n"), source...)
}

func bunFixture(t *testing.T, name string) []byte {
	t.Helper()
	source, err := os.ReadFile(filepath.Join("tests", name+".ts"))
	check(t, err)
	return bunScript(t, source)
}
