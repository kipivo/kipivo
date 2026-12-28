package host

import (
	"path/filepath"
	"testing"
)

func TestDiscoverExternalToolPaths(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("USERPROFILE", dir)
	t.Setenv("CODEX_BIN", filepath.Join(dir, "codex"))
	t.Setenv("PI_BIN", filepath.Join(dir, "pi"))
	t.Setenv("ACP_BIN", filepath.Join(dir, "acp"))
	r, err := Discover()
	if err != nil {
		t.Fatal(err)
	}
	if r.Codex != filepath.Join(dir, "codex") || r.Pi != filepath.Join(dir, "pi") || r.External != filepath.Join(dir, "acp") {
		t.Fatal("external tool overrides were not read from the launch environment")
	}
}
