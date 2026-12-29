package host

import (
	"context"
	"slices"
	"strings"

	cmdresolve "kipivo/internal/command"
)

// A canceled picker returns an empty identity and leaves the selection intact.
func (h *Host) pickProgram(ctx context.Context, locale string, invalid error) (identity, error) {
	path, err := h.dialogs.Pick(ctx, false, locale)
	if err != nil || ctx.Err() != nil {
		return identity{}, errGone
	}
	if path == "" {
		return identity{}, nil
	}
	agent := external(path)
	if agent.path == "" {
		return identity{}, invalid
	}
	return agent, nil
}

// Never forward a conversation to a different external executable.
func (w *workspace) replaceProgram(source string, next identity) {
	if old := w.sources.programs[source]; next.path == old.path && next.entry == old.entry && (next.path == "" || old.trusted()) {
		return
	}
	for _, c := range w.chats {
		if c.Source == source {
			c.Source = sourceDetached
		}
	}
	w.sources.programs[source] = next
}

func (h *Host) configureProgram(ctx context.Context, source string, next identity, picked bool) error {
	if ctx.Err() != nil {
		return errGone
	}
	choice := programChoice{Path: next.entry, Disabled: next.path == ""}
	if choice.Disabled {
		if previous := h.space.sources.programs[source]; previous.trusted() {
			choice.Path = previous.entry
		}
	} else if choice.Stamp = next.programStamp(); choice.Stamp == "" {
		return errCLI
	}
	if !picked && h.runtime.programOverride(source) != "" {
		// A launch override alone must never become a saved executable.
		choice.Path = ""
		choice.Stamp = ""
	}
	if err := h.runtime.saveProgram(source, choice); err != nil {
		return err
	}
	active := h.space.current.Source
	h.space.replaceProgram(source, next)
	if active == "" || active == source && h.space.current.Source == sourceDetached {
		h.space.startChat(h.space.defaultSourceID())
	}
	return nil
}

func (h *Host) ConfigureTools(ctx context.Context, rev int, action, locale string) (State, error) {
	if h.runtime.terminalProfile != "" {
		return State{}, errInvalid
	}
	return h.change(rev, func() error {
		if id, enable := strings.CutPrefix(action, "enable-"); enable {
			source := id
			if slices.Contains(acpAdapters, id) {
				source = sourceACP
			} else if !externalSource(id) {
				return errInvalid
			}
			if current := h.space.sources.programs[source]; current.trusted() || (current.path != "" && source != id) {
				return errInvalid
			}
			next := h.runtime.detectTool(toolSearchDirs(h.space.settings.CommandSearchDirs), id)
			if !next.trusted() {
				return errCLI
			}
			return h.configureProgram(ctx, source, next, false)
		}
		switch action {
		case "pick-command-dir":
			path, err := h.dialogs.Pick(ctx, true, locale)
			if err != nil || ctx.Err() != nil {
				return errGone
			}
			if path == "" {
				return nil
			}
			candidate := append(slices.Clone(h.space.settings.CommandSearchDirs), path)
			dirs, ok := cmdresolve.NormalizeExtraDirs(candidate)
			if !ok {
				return errInvalid
			}
			if slices.Equal(dirs, h.space.settings.CommandSearchDirs) {
				return nil
			}
			next := h.space.settings
			next.CommandSearchDirs = dirs
			store, err := h.settingsStore()
			if err != nil {
				return err
			}
			if err := store.save(next); err != nil {
				return err
			}
			h.space.settings = next
			return nil
		case sourceCodex, sourcePiCLI:
			next, err := h.pickProgram(ctx, locale, errCLI)
			if err != nil || next.path == "" {
				return err
			}
			return h.configureProgram(ctx, action, next, true)
		case "remove-codex", "remove-pi":
			return h.configureProgram(ctx, strings.TrimPrefix(action, "remove-"), identity{}, false)
		default:
			return errInvalid
		}
	})
}

func (h *Host) External(ctx context.Context, rev int, locale string, remove bool) (State, error) {
	if h.runtime.terminalProfile != "" {
		return State{}, errInvalid
	}
	return h.change(rev, func() error {
		var next identity
		if !remove {
			var err error
			next, err = h.pickProgram(ctx, locale, errACP)
			if err != nil || next.path == "" {
				return err
			}
		}
		return h.configureProgram(ctx, sourceACP, next, !remove)
	})
}

func (h *Host) Provider(ctx context.Context, rev int, req ProviderInput) (State, error) {
	return h.change(rev, func() error {
		if !h.space.sources.accepts(req) {
			return errInvalid
		}
		profiles, err := h.runtime.config(ctx, req)
		if err != nil {
			return err
		}
		return h.space.applyProfiles(req, profiles)
	})
}

func (h *Host) TestProvider(ctx context.Context, rev int, req ProviderInput) (ProviderProbeResult, error) {
	if err := h.lockRevision(rev); err != nil {
		return ProviderProbeResult{}, err
	}
	valid := req.ID == "" || (!externalSource(req.ID) && h.space.sources.label(req.ID) != "")
	r := h.runtime
	h.mu.Unlock()
	if !valid {
		return ProviderProbeResult{}, errInvalid
	}
	return r.testProvider(ctx, req)
}

func (w *workspace) applyProfiles(req ProviderInput, profiles modelProfiles) error {
	if req.Type == "save" && len(profiles) == 0 {
		return errConfig
	}
	w.sources.profiles = profiles
	// Editing a model rotates its ID. Do not send an earlier transcript to a new endpoint.
	if req.Type == "save" {
		w.startChat(profiles[0].ID)
	} else if req.ID == w.current.Source {
		w.startChat(w.defaultSourceID())
	}
	return nil
}
