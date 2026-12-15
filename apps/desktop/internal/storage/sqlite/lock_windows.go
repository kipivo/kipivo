//go:build windows

package sqlite

import (
	"os"
	"path/filepath"

	"kipivo.local/desktop/internal/apperr"
)

type fileLock struct {
	path string
	file *os.File
}

func acquireLock(dir string) (*fileLock, error) {
	lockPath := filepath.Join(dir, "kipivo.lock")
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		e := apperr.New(apperr.CodeStorageUnavailable, "storage.writer_locked")
		e.Cause = err
		return nil, e
	}
	return &fileLock{path: lockPath, file: f}, nil
}

func (l *fileLock) Release() error {
	if l == nil || l.file == nil {
		return nil
	}
	f := l.file
	l.file = nil
	closeErr := f.Close()
	removeErr := os.Remove(l.path)
	if closeErr != nil {
		return closeErr
	}
	return removeErr
}
