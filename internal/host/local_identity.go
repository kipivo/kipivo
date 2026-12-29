package host

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
)

// The local profile belongs to this desktop installation. No credential or
// account identifier crosses the WebView boundary. Existing installations
// retain their old storage key so even pending jobs keep the same owner.
const legacyLocalOwner = "guest"

type localIdentity struct {
	ID       string `json:"id"`
	Selected bool   `json:"selected"`
}

func (l localIdentity) owner() string {
	if l.ID == legacyLocalOwner || l.ID == "" {
		return legacyLocalOwner
	}
	// Keep local and site/user identifiers in separate namespaces.
	return fingerprint([]byte("kipivo:local:" + l.ID))
}

func (a *deviceAccount) identityPath() (string, error) {
	dir, err := a.runtime.privateDir("sessions")
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "local.json"), nil
}

// Serialize selection, device login and sign-out across all windows. Network
// calls and user prompts happen outside this lock.
func (a *deviceAccount) lockIdentity() (func(), error) {
	path, err := a.identityPath()
	if err != nil {
		return nil, err
	}
	return fileLock(path+".lock", true)
}

func (a *deviceAccount) readLocal() (localIdentity, error) {
	path, err := a.identityPath()
	if err != nil {
		return localIdentity{}, err
	}
	raw, err := loadPrivate(path, 1024)
	if err != nil || raw == nil {
		return localIdentity{}, err
	}
	var local localIdentity
	if json.Unmarshal(raw, &local) != nil || (local.ID != legacyLocalOwner && !localIDValid(local.ID)) {
		return localIdentity{}, errStore
	}
	return local, nil
}

func localIDValid(id string) bool {
	raw, err := hex.DecodeString(id)
	return err == nil && len(raw) == 16 && hex.EncodeToString(raw) == id
}

func (a *deviceAccount) saveLocal(local localIdentity) error {
	path, err := a.identityPath()
	if err != nil {
		return err
	}
	data, err := json.Marshal(local)
	if err != nil {
		return errStore
	}
	return atomicFile(path, data)
}

// A previous release stored local data before there was an identity picker.
// Detect it only on first selection. Never rename a live queue or its locks.
func (r Runtime) hasLegacyLocalData() (bool, error) {
	dir, err := r.privateDir("history")
	if err != nil {
		return false, err
	}
	if _, err := os.Lstat(filepath.Join(dir, legacyLocalOwner+".json")); err == nil {
		return true, nil
	} else if !os.IsNotExist(err) {
		return false, errStore
	}
	store, err := r.taskStore()
	if err != nil {
		return false, err
	}
	q, err := store.snapshot()
	if err != nil {
		return false, err
	}
	for _, t := range q.Items {
		if t.Owner == legacyLocalOwner {
			return true, nil
		}
	}
	for _, r := range q.Routines {
		if r.Owner == legacyLocalOwner {
			return true, nil
		}
	}
	for _, t := range q.Templates {
		if t.Owner == legacyLocalOwner {
			return true, nil
		}
	}
	for _, receipt := range q.Receipts {
		if receipt.Owner == legacyLocalOwner {
			return true, nil
		}
	}
	return false, nil
}

func (a *deviceAccount) selectLocal(ctx context.Context) error {
	if a.info.Status != accountSetup || a.flow.Load() != nil {
		return errAccount
	}
	unlock, err := a.lockIdentity()
	if err != nil {
		return err
	}
	defer unlock()
	if token, err := a.readToken(); err != nil {
		return err
	} else if token != "" || ctx.Err() != nil {
		return errGone
	}
	local, err := a.readLocal()
	if err != nil {
		return err
	}
	if local.ID == "" {
		legacy, err := a.runtime.hasLegacyLocalData()
		if err != nil {
			return err
		}
		local.ID = legacyLocalOwner
		if !legacy {
			local.ID = randomID()
		}
	}
	if !local.Selected {
		local.Selected = true
		if err := a.saveLocal(local); err != nil {
			return err
		}
	}
	a.installViewer(viewer{owner: local.owner()}, accountLocal, "", "")
	return nil
}
