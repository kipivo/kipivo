package host

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	cmdresolve "kipivo/internal/command"
	"kipivo/internal/corews"
)

const (
	maxSettingsBytes      = 64 << 10
	maxCustomInstructions = 4000
	defaultTerminalFont   = 12
	minTerminalFont       = 10
	maxTerminalFont       = 24
)

// UserSettings holds desktop user preferences. The six portable fields
// (locale, theme, sendKey, expandTools, terminalFontSize, customInstructions)
// can sync with a signed-in Kipivo account. Local-only fields (defaultSource,
// terminalShell, commandSearchDirs) stay on this computer.
type UserSettings struct {
	Locale             string   `json:"locale"`
	Theme              string   `json:"theme"`
	DefaultSource      string   `json:"defaultSource"`
	SendKey            string   `json:"sendKey"`
	ExpandTools        bool     `json:"expandTools"`
	TerminalShell      string   `json:"terminalShell"`
	TerminalFontSize   int      `json:"terminalFontSize"`
	CustomInstructions string   `json:"customInstructions"`
	CommandSearchDirs  []string `json:"commandSearchDirs,omitempty"`
	UpdatedAt          int64    `json:"updatedAt"`
}

type ShellOption struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

func defaultUserSettings() UserSettings {
	return UserSettings{
		Locale:           "system",
		Theme:            "system",
		SendKey:          "enter",
		TerminalFontSize: defaultTerminalFont,
	}
}

func validInstructions(text string) bool {
	if !utf8.ValidString(text) || utf8.RuneCountInString(text) > maxCustomInstructions {
		return false
	}
	for _, r := range text {
		if (r >= 0 && r < 0x20 && r != '\t' && r != '\n' && r != '\r') || r == 0x7f {
			return false
		}
	}
	return true
}

func validDefaultSource(id string) bool {
	if id == "" || externalSource(id) {
		return true
	}
	if len(id) > 64 {
		return false
	}
	for _, r := range id {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F') || r == '-') {
			return false
		}
	}
	return true
}

func validShellChoice(choice string) bool {
	if choice == "" {
		return true
	}
	for _, opt := range availableShells() {
		if opt.ID == choice {
			return true
		}
	}
	return false
}

func normalizeLocale(value string) (string, error) {
	switch value {
	case "", "system":
		return "system", nil
	case "en", "zh-CN":
		return value, nil
	default:
		return "", errInvalid
	}
}

func normalizeTheme(value string) (string, error) {
	switch value {
	case "", "system":
		return "system", nil
	case "light", "dark":
		return value, nil
	default:
		return "", errInvalid
	}
}

func normalizeSendKey(value string) (string, error) {
	switch value {
	case "", "enter":
		return "enter", nil
	case "modEnter":
		return "modEnter", nil
	default:
		return "", errInvalid
	}
}

func normalizeFontSize(size int) (int, error) {
	if size == 0 {
		return defaultTerminalFont, nil
	}
	if size < minTerminalFont || size > maxTerminalFont {
		return 0, errInvalid
	}
	return size, nil
}

func normalizeSettings(in UserSettings) (UserSettings, error) {
	locale, err := normalizeLocale(in.Locale)
	if err != nil {
		return UserSettings{}, err
	}
	theme, err := normalizeTheme(in.Theme)
	if err != nil {
		return UserSettings{}, err
	}
	sendKey, err := normalizeSendKey(in.SendKey)
	if err != nil {
		return UserSettings{}, err
	}
	fontSize, err := normalizeFontSize(in.TerminalFontSize)
	if err != nil {
		return UserSettings{}, err
	}
	if !validDefaultSource(in.DefaultSource) {
		return UserSettings{}, errInvalid
	}
	shellChoice := in.TerminalShell
	if shellChoice == "auto" {
		shellChoice = ""
	}
	if !validShellChoice(shellChoice) {
		return UserSettings{}, errInvalid
	}
	trimmed := strings.TrimSpace(in.CustomInstructions)
	if !validInstructions(trimmed) {
		return UserSettings{}, errInvalid
	}
	searchDirs, ok := cmdresolve.NormalizeExtraDirs(in.CommandSearchDirs)
	if !ok {
		return UserSettings{}, errInvalid
	}
	out := UserSettings{
		Locale:             locale,
		Theme:              theme,
		DefaultSource:      in.DefaultSource,
		SendKey:            sendKey,
		ExpandTools:        in.ExpandTools,
		TerminalShell:      shellChoice,
		TerminalFontSize:   fontSize,
		CustomInstructions: trimmed,
		CommandSearchDirs:  searchDirs,
	}
	if in.UpdatedAt > 0 {
		out.UpdatedAt = in.UpdatedAt
	}
	return out, nil
}

type settingsStore struct {
	path string
	ws   *corews.Client
}

// The Rust settings mirror belongs to the local desktop profile. A cloud
// session has its own cache so a newer local custom prompt is never pushed
// to an account merely because the user chose to sign in.
func (h *Host) settingsStore() (settingsStore, error) {
	if h.auth.info.Status == accountSignedIn {
		dir, err := h.runtime.privateDir("preferences")
		if err != nil {
			return settingsStore{}, err
		}
		return settingsStore{path: filepath.Join(dir, h.auth.owner()+".json")}, nil
	}
	return h.runtime.settingsStore()
}

func (r Runtime) settingsStore() (settingsStore, error) {
	if ensureProfile(r.Profile) != nil {
		return settingsStore{}, errStore
	}
	return settingsStore{path: filepath.Join(r.Profile, "settings.json"), ws: r.ws}, nil
}

func (store settingsStore) load() (UserSettings, error) {
	raw, err := loadPrivate(store.path, maxSettingsBytes)
	if err != nil {
		return defaultUserSettings(), err
	}
	if raw == nil {
		return defaultUserSettings(), nil
	}
	var loaded UserSettings
	if json.Unmarshal(raw, &loaded) != nil {
		return defaultUserSettings(), errStore
	}
	// Reset stale shell choices or cross-OS search dirs without rejecting the whole file.
	if !validShellChoice(loaded.TerminalShell) {
		loaded.TerminalShell = ""
	}
	if _, ok := cmdresolve.NormalizeExtraDirs(loaded.CommandSearchDirs); !ok {
		loaded.CommandSearchDirs = nil
	}
	return normalizeSettings(loaded)
}

func (store settingsStore) save(next UserSettings) error {
	unlock, err := fileLock(store.path+".lock", true)
	if err != nil {
		return err
	}
	defer unlock()
	data, err := json.MarshalIndent(next, "", "  ")
	if err != nil || len(data) > maxSettingsBytes {
		return errStore
	}
	if err := atomicFile(store.path, append(data, '\n')); err != nil {
		return err
	}
	if store.ws != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		_ = store.ws.Call(ctx, "settings.set", next, nil)
		cancel()
	}
	return nil
}

func (h *Host) loadLocalSettings() {
	store, err := h.settingsStore()
	if err != nil {
		h.space.settings = defaultUserSettings()
		h.space.settingsSync = "local"
		return
	}
	loaded, err := store.load()
	if err != nil {
		h.space.settings = defaultUserSettings()
		h.space.settingsSync = "error"
		return
	}
	if !h.auth.ready() {
		appearance := defaultUserSettings()
		appearance.Locale, appearance.Theme = loaded.Locale, loaded.Theme
		h.space.settings = appearance
		h.space.settingsSync = h.baseSyncStatus()
		return
	}
	if h.auth.info.Status == accountSignedIn && loaded.UpdatedAt == 0 {
		// A new account starts with this device's appearance and tool
		// choices. Its portable settings are populated by the account.
		if device, err := h.runtime.settingsStore(); err == nil {
			if base, err := device.load(); err == nil {
				loaded.Locale, loaded.Theme = base.Locale, base.Theme
				loaded.DefaultSource, loaded.TerminalShell = base.DefaultSource, base.TerminalShell
				loaded.CommandSearchDirs = append([]string(nil), base.CommandSearchDirs...)
			}
		}
	}
	h.space.settings = loaded
	h.space.settingsSync = h.baseSyncStatus()
	if store.ws != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		var fromDB UserSettings
		if err := store.ws.Call(ctx, "settings.get", map[string]any{}, &fromDB); err == nil {
			if fromDB.UpdatedAt > loaded.UpdatedAt {
				if !validShellChoice(fromDB.TerminalShell) {
					fromDB.TerminalShell = ""
				}
				if _, ok := cmdresolve.NormalizeExtraDirs(fromDB.CommandSearchDirs); !ok {
					fromDB.CommandSearchDirs = nil
				}
				if normalized, normErr := normalizeSettings(fromDB); normErr == nil {
					h.space.settings = normalized
					return
				}
			}
		}
		_ = store.ws.Call(ctx, "settings.set", loaded, nil)
	}
}

func (h *Host) SaveSettings(ctx context.Context, rev int, input UserSettings) (State, error) {
	return h.change(rev, func() error {
		next, err := normalizeSettings(input)
		if err != nil {
			return err
		}
		next.UpdatedAt = time.Now().UnixMilli()
		return h.persistAndPushSettings(ctx, next)
	})
}

func (h *Host) ResetSettings(ctx context.Context, rev int, locale string) (State, error) {
	return h.change(rev, func() error {
		if !h.dialogs.Confirm(ctx, "reset-settings", locale, h.runtime.Profile, "") {
			return nil
		}
		if ctx.Err() != nil {
			return errGone
		}
		next := defaultUserSettings()
		next.UpdatedAt = time.Now().UnixMilli()
		return h.persistAndPushSettings(ctx, next)
	})
}

func (h *Host) ImportSettings(ctx context.Context, rev int, raw string) (State, error) {
	return h.change(rev, func() error {
		if len(raw) == 0 || len(raw) > maxSettingsBytes {
			return errInvalid
		}
		var parsed UserSettings
		if json.Unmarshal([]byte(raw), &parsed) != nil {
			return errInvalid
		}
		if !validShellChoice(parsed.TerminalShell) {
			parsed.TerminalShell = ""
		}
		if _, ok := cmdresolve.NormalizeExtraDirs(parsed.CommandSearchDirs); !ok {
			parsed.CommandSearchDirs = nil
		}
		next, err := normalizeSettings(parsed)
		if err != nil {
			return err
		}
		next.UpdatedAt = time.Now().UnixMilli()
		return h.persistAndPushSettings(ctx, next)
	})
}
