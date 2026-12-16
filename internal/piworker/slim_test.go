//go:build pi_slim

package piworker

import (
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestSlimCLIEmbedsNativeWorker(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CACHE_HOME", home)
	t.Setenv("PATH", "")
	path, err := extract()
	if err != nil {
		t.Fatal(err)
	}
	rel, err := filepath.Rel(home, path)
	if err != nil || !filepath.IsLocal(rel) {
		t.Fatal("worker extracted outside the isolated home")
	}
	source, err := locate()
	if err != nil {
		t.Fatal(err)
	}
	_, file, _, ok := runtime.Caller(0)
	if ok && filepath.IsAbs(file) {
		want := filepath.Join(filepath.Dir(file), "build", "slim", runtime.GOOS+"-"+runtime.GOARCH, "worker")
		if source != want {
			t.Fatalf("tests selected %q, want %q", source, want)
		}
	}
	for _, name := range []string{source, path} {
		f, err := os.Open(name)
		if err != nil {
			t.Fatal(err)
		}
		hash := sha256.New()
		_, err = io.Copy(hash, f)
		f.Close()
		if err != nil || fmt.Sprintf("%x", hash.Sum(nil)) != filepath.Base(path) {
			t.Fatalf("CLI worker differs from the native Slim build: %v", err)
		}
	}
}
