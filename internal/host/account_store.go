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
	unlock, err := a.lockIdentity()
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
	local, err := a.readLocal()
	if err != nil {
		return err
	}
	if local.Selected {
		local.Selected = false
		if err := a.saveLocal(local); err != nil {
			return err
		}
		if err := atomicFile(path, []byte(next)); err != nil {
			local.Selected = true
			_ = a.saveLocal(local)
			return err
		}
		return nil
	}
	return atomicFile(path, []byte(next))
}

// A device token always takes precedence. A temporary verification failure
// must never open the local profile or its saved conversations.
func (a *deviceAccount) selection() (string, localIdentity, error) {
	unlock, err := a.lockIdentity()
	if err != nil {
		return "", localIdentity{}, err
	}
	defer unlock()
	if a.site != "" {
		token, err := a.readToken()
		if err != nil || token != "" {
			return token, localIdentity{}, err
		}
	}
	local, err := a.readLocal()
	return "", local, err
}
