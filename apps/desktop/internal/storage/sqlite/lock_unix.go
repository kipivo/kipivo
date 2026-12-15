//go:build unix

package sqlite

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"

	"kipivo.local/desktop/internal/apperr"
)

type fileLock struct {
	file *os.File
}

func acquireLock(dir string) (*fileLock, error) {
	lockPath := filepath.Join(dir, "kipivo.lock")
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		e := apperr.New(apperr.CodeStorageUnavailable, "storage.lock_open_failed")
		e.Cause = err
		return nil, e
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
			e := apperr.New(apperr.CodeStorageUnavailable, "storage.writer_locked")
			e.Cause = err
			return nil, e
		}
		e := apperr.New(apperr.CodeStorageUnavailable, "storage.lock_failed")
		e.Cause = err
		return nil, e
	}
	return &fileLock{file: f}, nil
}

func (l *fileLock) Release() error {
	if l == nil || l.file == nil {
		return nil
	}
	f := l.file
	l.file = nil
	unlockErr := syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
	closeErr := f.Close()
	if unlockErr != nil {
		return unlockErr
	}
	return closeErr
}
