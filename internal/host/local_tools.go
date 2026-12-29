package host

import (
	"path/filepath"
	"slices"

	cmdresolve "kipivo/internal/command"
)

// Only these standalone adapters can start in ACP stdio mode without
// arguments. Other agents remain available through the native picker.
var acpAdapters = []string{"codex-acp", "claude-agent-acp", "claude-code-acp"}

// LocalTool carries a host-defined ID and a display name, never a path.
// Installed means executable on disk, not authenticated or running.
type LocalTool struct {
	ID                string `json:"id"`
	Source            string `json:"source"`
	Name              string `json:"name"`
	Protocol          string `json:"protocol"`
	Shell             bool   `json:"shell"`
	Installed         bool   `json:"installed"`
	Enabled           bool   `json:"enabled"`
	NeedsConfirmation bool   `json:"needsConfirmation,omitempty"`
	Program           string `json:"program,omitempty"`
}

func (r Runtime) detectTool(dirs []string, id string) identity {
	if externalSource(id) {
		entry := r.programChoice(id).Path
		selected := external(entry)
		if selected.path != "" || r.programOverride(id) != "" {
			return selected
		}
		if id == sourceACP {
			// A package manager may have moved the adapter to a new bin
			// directory. Offer only the same known entry, never a different
			// provider or a custom picker basename from another directory.
			base := filepath.Base(entry)
			for _, adapter := range acpAdapters {
				if cmdresolve.MatchesCommandName(base, adapter) {
					return findTool(dirs, adapter)
				}
			}
			return identity{}
		}
	} else if r.External != "" || !slices.Contains(acpAdapters, id) {
		return identity{}
	}
	return findTool(dirs, id)
}

// Scanning must never execute a candidate, attach a conversation or change
// the workspace revision. Keep filesystem probes outside the session lock.
func (h *Host) LocalTools(rev int) ([]LocalTool, error) {
	if h.runtime.terminalProfile != "" {
		return nil, errInvalid
	}
	if err := h.lockReadRevision(rev); err != nil {
		return nil, err
	}
	programs := h.space.sources.programs
	codex, pi, acp := programs[sourceCodex], programs[sourcePiCLI], programs[sourceACP]
	extraDirs := slices.Clone(h.space.settings.CommandSearchDirs)
	h.mu.RUnlock()

	dirs := toolSearchDirs(extraDirs)
	status := func(id, name string, current identity) LocalTool {
		d := driverFor(id)
		tool := LocalTool{ID: id, Source: id, Name: name, Protocol: d.protocol, Shell: d.shell}
		if current.trusted() {
			tool.Enabled, tool.Installed = true, true
			tool.Program = filepath.Base(current.path)
		} else {
			tool.NeedsConfirmation = current.path != ""
			tool.Installed = h.runtime.detectTool(dirs, id).trusted()
		}
		return tool
	}
	tools := []LocalTool{status(sourceCodex, driverFor(sourceCodex).name, codex), status(sourcePiCLI, driverFor(sourcePiCLI).name, pi)}
	if acp.path != "" {
		name := acp.entry
		if name == "" {
			name = acp.path
		}
		return append(tools, status(sourceACP, filepath.Base(name), acp)), nil
	}
	// A disabled custom adapter can be re-enabled without a second picker.
	// Avoid listing it twice when it also matches a known command.
	previous := h.runtime.detectTool(dirs, sourceACP)
	for _, id := range acpAdapters {
		if candidate := h.runtime.detectTool(dirs, id); candidate.path != "" {
			if candidate.path == previous.path {
				previous = identity{}
			}
			tools = append(tools, LocalTool{ID: id, Source: sourceACP, Protocol: driverFor(sourceACP).protocol, Name: id, Installed: true})
		}
	}
	if previous.path != "" {
		tools = append(tools, LocalTool{ID: sourceACP, Source: sourceACP, Protocol: driverFor(sourceACP).protocol, Name: filepath.Base(previous.path), Installed: true})
	}
	return tools, nil
}
