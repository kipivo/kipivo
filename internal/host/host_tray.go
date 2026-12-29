package host

import (
	"context"
	"path/filepath"
)

// TrayStatus is a read-only snapshot of workspace, account, preference sync,
// and background-task status for the native system tray popover.
type TrayStatus struct {
	Locale        string
	Project       string
	Model         string
	AccountName   string
	AccountStatus string
	AllowWrite    bool
	BrowserHost   string
	TasksRunning  bool
	TasksPaused   bool
	TasksQueued   int
	TasksTotal    int
	SyncStatus    string
}

func (h *Host) TrayStatus() TrayStatus {
	h.mu.RLock()
	account := h.auth.public()
	owner := h.auth.owner()
	ready := h.auth.ready()
	runtime := h.runtime
	status := TrayStatus{
		Locale:        h.space.settings.Locale,
		AccountName:   account.Name,
		AccountStatus: account.Status,
		AllowWrite:    h.space.permissions.write,
		BrowserHost:   h.space.permissions.browser,
		SyncStatus:    h.space.settingsSync,
	}
	if h.space.folder.path != "" {
		status.Project = filepath.Base(h.space.folder.path)
	}
	if h.space.current != nil {
		status.Model = h.space.current.Label
	}
	h.mu.RUnlock()

	if ready {
		if store, err := runtime.taskStore(); err == nil {
			if active, err := store.active(); err == nil {
				status.TasksRunning = active
			}
			if q, err := store.snapshot(); err == nil {
				status.TasksPaused = q.Paused
				for _, item := range q.Items {
					if item.Owner != owner {
						continue
					}
					status.TasksTotal++
					if item.pending() {
						status.TasksQueued++
					}
				}
			}
		}
	}
	return status
}

// SyncSettingsFromTray reconciles preferences for a signed-in account without
// requiring a WebView revision token.
func (h *Host) SyncSettingsFromTray(ctx context.Context) {
	if !h.mu.TryLock() {
		return
	}
	defer h.mu.Unlock()
	if h.turns.busy() || h.auth.info.Status != accountSignedIn {
		return
	}
	h.syncPreferencesLocked(ctx)
}
