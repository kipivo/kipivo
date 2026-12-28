package host

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
)

var errStore = errors.New("STORE_FAILED")

type lockOptions struct {
	wait   bool
	shared bool
}

func fileLock(path string, wait bool) (func(), error) {
	return lockProfileFile(path, lockOptions{wait: wait})
}

func fingerprint(b []byte) string { v := sha256.Sum256(b); return hex.EncodeToString(v[:]) }

// Directory names and keys are chosen by the host. No path from the renderer
// is used to construct a profile filename.
func (r Runtime) privateDir(name string) (string, error) {
	if ensureProfile(r.Profile) != nil {
		return "", errStore
	}
	dir := filepath.Join(r.Profile, name)
	if ensureProfile(dir) != nil {
		return "", errStore
	}
	return dir, nil
}
func loadPrivate(path string, limit int64) ([]byte, error) {
	// A concurrent atomic rename can unlink the old inode between open and fstat
	// (dropping Nlink from 1 to 0). Retry briefly on that displaced snapshot;
	// hard-linked files (Nlink > 1), symlinks, and bad permissions fail immediately.
	for range 4 {
		f, err := openPrivate(path)
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		if err != nil {
			return nil, errStore
		}
		i, err := f.Stat()
		if err != nil || !i.Mode().IsRegular() || i.Size() > limit {
			_ = f.Close()
			return nil, errStore
		}
		if !privateFile(f, i) {
			displaced := unlinkedFile(f, i)
			_ = f.Close()
			if displaced {
				continue
			}
			return nil, errStore
		}
		raw, err := io.ReadAll(io.LimitReader(f, limit+1))
		_ = f.Close()
		if err != nil || int64(len(raw)) > limit {
			return nil, errStore
		}
		return raw, nil
	}
	return nil, errStore
}
func atomicFile(path string, raw []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".updating-*")
	if err != nil {
		return errStore
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(raw); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err != nil || closeErr != nil {
		return errStore
	}
	if os.Rename(f.Name(), path) != nil {
		return errStore
	}
	return nil
}

// Embed by value to preserve the flat Root and Key fields on disk. A saved
// path alone does not authorize a replacement directory at that location.
type projectRef struct {
	Root, Key string
}

func (i identity) key() string { return i.keyFor(i.path) }

func (i identity) reference() projectRef {
	return projectRef{Root: i.path, Key: i.key()}
}

func (ref projectRef) resolveProject(profile string) (identity, error) {
	dir, err := project(ref.Root, profile)
	if err != nil || ref.Key == "" || dir.key() != ref.Key {
		return identity{}, errProject
	}
	return dir, nil
}
