package host

import (
	"context"
	"strings"

	"kipivo/internal/browser"
)

type Grant struct {
	Kind    string `json:"kind"`
	Enabled bool   `json:"enabled"`
	Domain  string `json:"domain"`
	Locale  string `json:"locale"`
}

// Resolve policy before prompting. A rejected or unchanged request leaves
// the current session and all existing grants intact.
func (h *Host) Grant(ctx context.Context, rev int, g Grant) (State, error) {
	return h.change(rev, func() error {
		next, err := h.space.requestAccess(g)
		if err != nil || next == h.space.permissions {
			return err
		}
		if g.Enabled && !h.dialogs.Confirm(ctx, g.warning(h.space.current.Source), g.Locale, h.space.folder.path, next.browser) {
			return nil
		}
		if ctx.Err() != nil || !h.space.folder.valid() {
			return errGone
		}
		h.space.permissions = next
		return nil
	})
}

func (g Grant) warning(source string) string {
	if cliSource(source) {
		return source + "-write"
	}
	return g.Kind
}

func (w *workspace) requestAccess(g Grant) (access, error) {
	if !w.folder.valid() {
		return access{}, errProject
	}
	source := w.current.Source
	if w.sources.label(source) == "" {
		return access{}, errAccess
	}
	return g.apply(w.permissions, source)
}

func (g Grant) apply(next access, source string) (access, error) {
	switch g.Kind {
	case "write":
		if !driverFor(source).write {
			return access{}, errAccess
		}
		next.write = g.Enabled
	case "browser":
		if !driverFor(source).browser {
			return access{}, errAccess
		}
		next.browser = ""
		if g.Enabled {
			next.browser = strings.ToLower(strings.TrimSpace(g.Domain))
			if !validDomain(next.browser) || !browser.Available() {
				return access{}, errInvalid
			}
		}
	default:
		return access{}, errInvalid
	}
	return next, nil
}
