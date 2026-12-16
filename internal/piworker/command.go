// Package piworker locates the Bun-compiled Pi runtime embedded by native builds.
package piworker

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
)

var errNotBuilt = errors.New("missing Pi worker")

var prepare = sync.OnceValues(func() (string, error) {
	name := "assets/" + runtime.GOOS + "-" + runtime.GOARCH + "/build/worker"
	file, err := assets.Open(name)
	if os.IsNotExist(err) {
		return "", errNotBuilt
	}
	if err != nil {
		return "", err
	}
	defer file.Close()
	h := sha256.New()
	if _, err := io.Copy(h, file); err != nil {
		return "", err
	}
	digest := fmt.Sprintf("%x", h.Sum(nil))
	cache, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(cache, "com.kipivo.desktop", "pi")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return "", os.ErrPermission
	}
	path := filepath.Join(dir, digest)
	if info, err := os.Lstat(path); err == nil && info.Mode().IsRegular() && info.Mode().Perm() == 0700 {
		if existing, err := os.Open(path); err == nil {
			h.Reset()
			_, err = io.Copy(h, existing)
			existing.Close()
			if err == nil && fmt.Sprintf("%x", h.Sum(nil)) == digest {
				return path, nil
			}
		}
	}
	src, err := assets.Open(name)
	if err != nil {
		return "", err
	}
	defer src.Close()
	tmp, err := os.CreateTemp(dir, ".worker-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	_, err = io.Copy(tmp, src)
	closeErr := tmp.Close()
	if err != nil {
		return "", err
	}
	if closeErr != nil {
		return "", closeErr
	}
	if err := os.Chmod(tmp.Name(), 0700); err != nil {
		return "", err
	}
	return path, os.Rename(tmp.Name(), path)
})

// Packaged builds never resolve executables through PATH. Before the first
// native build a source checkout can run the pinned modules using local Bun.
func Command(ctx context.Context) (*exec.Cmd, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	path, err := prepare()
	if canceled := ctx.Err(); canceled != nil {
		return nil, canceled
	}
	var cmd *exec.Cmd
	if err == nil {
		cmd = exec.CommandContext(ctx, path)
		cmd.Dir = filepath.Dir(path)
	} else if errors.Is(err, errNotBuilt) {
		_, file, _, ok := runtime.Caller(0)
		if !ok || !filepath.IsAbs(file) {
			return nil, err
		}
		root := filepath.Join(filepath.Dir(file), "..", "..")
		if _, e := os.Stat(filepath.Join(root, "node_modules", "@earendil-works", "pi-agent-core", "package.json")); e != nil {
			return nil, err
		}
		cmd = exec.CommandContext(ctx, "bun", "--no-env-file", "--no-install", filepath.Join(root, "tools", "pi-worker.ts"))
		cmd.Dir = root
		// Version manager shims need HOME and PATH to resolve local Bun.
		cmd.Env = []string{"HOME=" + os.Getenv("HOME"), "PATH=" + os.Getenv("PATH")}
	} else {
		return nil, err
	}
	cmd.Env = append(cmd.Env, "LANG=en_US.UTF-8")
	return cmd, nil
}
