package host

import (
	"encoding/json"
	"path/filepath"
	"strconv"
)

// Store the selected executable, never its grants. The original acp.json
// format contains just Path and remains readable. A disabled tool stays off
// even if the same launch override is still set when the app reopens.
type programChoice struct {
	Path     string `json:",omitempty"`
	Stamp    string `json:",omitempty"`
	Disabled bool   `json:",omitempty"`
}

// Persist the same identity checks used before launch. Preserve the original
// entry point so that a package manager changing its target requires opt-in.
func (i identity) programStamp() string {
	if !i.trusted() {
		return ""
	}
	key := i.key()
	if key == "" {
		return ""
	}
	return fingerprint([]byte(key + ":" + strconv.FormatInt(i.info.Size(), 10) + ":" + strconv.FormatInt(i.info.ModTime().UnixNano(), 10)))
}

func (r Runtime) programOverride(source string) string {
	switch source {
	case sourceCodex:
		return r.Codex
	case sourcePiCLI:
		return r.Pi
	case sourceACP:
		return r.External
	default:
		return ""
	}
}

func (r Runtime) programChoice(source string) programChoice {
	if !externalSource(source) {
		return programChoice{Disabled: true}
	}
	var saved programChoice
	raw, err := loadPrivate(filepath.Join(r.Profile, source+".json"), 4096)
	if err != nil || (raw != nil && json.Unmarshal(raw, &saved) != nil) {
		return programChoice{Disabled: true}
	}
	if override := r.programOverride(source); override != "" {
		saved.Path = override
		saved.Stamp = ""
	}
	return saved
}

func (r Runtime) loadProgram(source string) identity {
	saved := r.programChoice(source)
	if saved.Disabled {
		return identity{}
	}
	selected := external(saved.Path)
	// Legacy preferences have no identity stamp. Show them for reconnection
	// without trusting whatever happens to occupy the old path today.
	if saved.Path != "" && r.programOverride(source) == "" && (saved.Stamp == "" || selected.programStamp() != saved.Stamp) {
		return identity{path: saved.Path, entry: saved.Path}
	}
	return selected
}

func (r Runtime) saveProgram(source string, saved programChoice) error {
	if !externalSource(source) || ensureProfile(r.Profile) != nil {
		return errStore
	}
	raw, err := json.Marshal(saved)
	if err != nil || len(raw) > 4096 {
		return errStore
	}
	path := filepath.Join(r.Profile, source+".json")
	unlock, err := fileLock(path+".lock", false)
	if err != nil {
		return err
	}
	defer unlock()
	return atomicFile(path, raw)
}
