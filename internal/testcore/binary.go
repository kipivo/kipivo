// Package testcore locates the exact helper built for Go integration tests.
// Production code must use the verified desktop bundle.
package testcore

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"testing"
)

func Binary(t testing.TB) string {
	t.Helper()
	path, err := build()
	if err != nil {
		t.Fatal(err)
	}
	return path
}

// Build once per test process. Cargo chooses the target directory, profile
// layout and extension, including for custom targets and cached builds.
var build = sync.OnceValues(func() (string, error) {
	home := os.Getenv("CARGO_HOME")
	if home == "" {
		if user, err := os.UserHomeDir(); err == nil {
			home = filepath.Join(user, ".cargo")
		}
	}
	cargo := "cargo"
	if runtime.GOOS == "windows" {
		cargo += ".exe"
	}
	if local := filepath.Join(home, "bin", cargo); filepath.IsAbs(local) {
		if info, err := os.Stat(local); err == nil && info.Mode().IsRegular() {
			cargo = local
		}
	}
	cmd := exec.Command(cargo, "build", "--locked", "-p", "kipivo-core", "--bin", "kipivo-core", "--message-format=json-render-diagnostics")
	cmd.Dir = "../.."
	cmd.Stderr = os.Stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("build kipivo-core: %w", err)
	}
	return executable(bytes.NewReader(out))
})

func executable(in io.Reader) (string, error) {
	var path string
	decoder := json.NewDecoder(in)
	for {
		var event struct {
			Reason     string
			Executable string
			Target     struct {
				Name string
				Kind []string
			}
			Profile struct{ Test bool }
		}
		if err := decoder.Decode(&event); errors.Is(err, io.EOF) {
			break
		} else if err != nil {
			return "", fmt.Errorf("decode Cargo artifact: %w", err)
		}
		if event.Reason != "compiler-artifact" || event.Target.Name != "kipivo-core" ||
			event.Profile.Test || !slices.Contains(event.Target.Kind, "bin") || event.Executable == "" {
			continue
		}
		if path != "" || !filepath.IsAbs(event.Executable) {
			return "", errors.New("expected a single absolute kipivo-core executable")
		}
		path = event.Executable
	}
	if path == "" {
		return "", errors.New("Cargo did not report a kipivo-core executable")
	}
	return path, nil
}
