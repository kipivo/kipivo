package host

import (
	"os"
	"path/filepath"
)

func (a *deviceAccount) tokenPath() (string, error) {
	dir, err := a.runtime.privateDir("sessions")
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, fingerprint([]byte(a.site))+".token"), nil
}
func (a *deviceAccount) readToken() (string, error) {
	path, err := a.tokenPath()
	if err != nil {
		return "", err
	}
	data, err := loadPrivate(path, 4096)
	if err != nil || data != nil && !tokenFormat.Match(data) {
		return "", errStore
	}
	return string(data), nil
}

// Compare the value under a process lock. A second desktop may have
// established a different session while the first one was waiting on HTTP.
func (a *deviceAccount) replaceToken(previous, next string) error {
	path, err := a.tokenPath()
	if err != nil {
		return err
	}
	unlock, err := fileLock(path+".lock", true)
	if err != nil {
		return err
	}
	defer unlock()
	current, err := a.readToken()
	if err != nil || current != previous {
		return errStore
	}
	if next == "" {
		if os.Remove(path) != nil {
			return errStore
		}
		return nil
	}
	if len(next) > 4096 || !tokenFormat.MatchString(next) {
		return errStore
	}
	return atomicFile(path, []byte(next))
}
