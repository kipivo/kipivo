package host

import (
	"context"
	"strings"
	"time"
)

type remotePreferences struct {
	Locale             string `json:"locale"`
	Theme              string `json:"theme"`
	SendKey            string `json:"sendKey"`
	ExpandTools        bool   `json:"expandTools"`
	TerminalFontSize   int    `json:"terminalFontSize"`
	CustomInstructions string `json:"customInstructions"`
	UpdatedAt          string `json:"updatedAt,omitempty"`
}

func (s UserSettings) portable() remotePreferences {
	return remotePreferences{
		Locale:             s.Locale,
		Theme:              s.Theme,
		SendKey:            s.SendKey,
		ExpandTools:        s.ExpandTools,
		TerminalFontSize:   s.TerminalFontSize,
		CustomInstructions: s.CustomInstructions,
	}
}

func (s UserSettings) mergeRemote(remote remotePreferences, updatedAt int64) (UserSettings, error) {
	merged := s
	merged.Locale = remote.Locale
	merged.Theme = remote.Theme
	merged.SendKey = remote.SendKey
	merged.ExpandTools = remote.ExpandTools
	merged.TerminalFontSize = remote.TerminalFontSize
	merged.CustomInstructions = remote.CustomInstructions
	merged.UpdatedAt = updatedAt
	return normalizeSettings(merged)
}

func parseRemoteTimestamp(raw string) int64 {
	if strings.TrimSpace(raw) == "" {
		return 0
	}
	parsed, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return 0
	}
	return parsed.UnixMilli()
}

func (h *Host) baseSyncStatus() string {
	if h.auth.offline() {
		return "offline"
	}
	if h.auth.token == "" || h.auth.site == "" {
		return "local"
	}
	return "synced"
}

func (h *Host) syncPreferencesLocked(ctx context.Context) {
	if h.auth.offline() {
		h.space.settingsSync = "offline"
		return
	}
	if h.auth.token == "" || h.auth.site == "" {
		h.space.settingsSync = "local"
		return
	}
	syncCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	remote, err := h.auth.site.fetchPreferences(syncCtx, h.auth.token)
	if err != nil {
		h.space.settingsSync = "error"
		return
	}
	remoteMs := parseRemoteTimestamp(remote.UpdatedAt)
	local := h.space.settings
	switch {
	case remoteMs > local.UpdatedAt:
		h.applyRemotePreferences(local, remote, remoteMs)
	case local.UpdatedAt > remoteMs:
		h.pushLocalPreferences(syncCtx, local)
	default:
		h.space.settingsSync = "synced"
	}
}

func (h *Host) applyRemotePreferences(local UserSettings, remote remotePreferences, remoteMs int64) {
	merged, err := local.mergeRemote(remote, remoteMs)
	if err != nil {
		h.space.settingsSync = "error"
		return
	}
	store, err := h.runtime.settingsStore()
	if err != nil || store.save(merged) != nil {
		h.space.settingsSync = "error"
		return
	}
	if merged.CustomInstructions != local.CustomInstructions {
		h.turns.disconnect()
	}
	h.space.settings = merged
	h.space.settingsSync = "synced"
}

func (h *Host) pushLocalPreferences(ctx context.Context, local UserSettings) {
	pushed, err := h.auth.site.pushPreferences(ctx, h.auth.token, local.portable())
	if err != nil {
		h.space.settingsSync = "error"
		return
	}
	if ts := parseRemoteTimestamp(pushed.UpdatedAt); ts > 0 {
		local.UpdatedAt = ts
		if store, storeErr := h.runtime.settingsStore(); storeErr == nil {
			_ = store.save(local)
		}
		h.space.settings = local
	}
	h.space.settingsSync = "synced"
}

func (h *Host) persistAndPushSettings(ctx context.Context, next UserSettings) error {
	store, err := h.runtime.settingsStore()
	if err != nil {
		return err
	}
	prevInstructions := h.space.settings.CustomInstructions
	if err := store.save(next); err != nil {
		return err
	}
	h.space.settings = next
	if prevInstructions != next.CustomInstructions {
		h.turns.disconnect()
	}
	if h.auth.offline() {
		h.space.settingsSync = "offline"
		return nil
	}
	if h.auth.token == "" || h.auth.site == "" {
		h.space.settingsSync = "local"
		return nil
	}
	syncCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	h.pushLocalPreferences(syncCtx, next)
	return nil
}

func (h *Host) SyncSettings(ctx context.Context, rev int) (State, error) {
	return h.change(rev, func() error {
		if h.auth.offline() || h.auth.token == "" || h.auth.site == "" {
			return errAccount
		}
		h.syncPreferencesLocked(ctx)
		return nil
	})
}
