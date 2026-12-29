package host

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"

	"kipivo/internal/terminal"
)

var errTerminal = terminal.ErrFailed

type TerminalRequest struct {
	Action   string `json:"action"`
	ID       string `json:"id"`
	Revision int    `json:"revision"`
	Locale   string `json:"locale"`
	Data     string `json:"data"`
	Cols     int    `json:"cols"`
	Rows     int    `json:"rows"`
}
type TerminalReply struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Data  string `json:"data"`
	Ended bool   `json:"ended"`
}

func prepareShell(folder identity, r TerminalRequest, choice string) (terminal.Spec, error) {
	spec := terminal.Spec{Dir: folder.path, Cols: r.Cols, Rows: r.Rows, Program: resolveShell(choice)}
	if spec.Dir == "" {
		dir, err := os.MkdirTemp("", "kipivo-shell-")
		if err != nil {
			return terminal.Spec{}, errTerminal
		}
		spec.Dir, spec.Scratch = dir, true
	} else if !folder.valid() {
		return terminal.Spec{}, errProject
	}
	return spec, nil
}

func (h *Host) newShell(ctx context.Context, r TerminalRequest) (TerminalReply, error) {
	if err := h.lockRevision(r.Revision); err != nil {
		return TerminalReply{}, err
	}
	folder := h.space.folder
	shellChoice := h.space.settings.TerminalShell
	h.mu.Unlock()
	if h.terminals.Full() {
		return TerminalReply{}, errLimit
	}
	spec, err := prepareShell(folder, r, shellChoice)
	if err != nil {
		return TerminalReply{}, err
	}
	var reply TerminalReply
	if !h.dialogs.Confirm(ctx, "shell", r.Locale, spec.Dir, spec.Program) {
		err = errAccess
	} else {
		reply, err = h.startShell(ctx, r.Revision, spec)
	}
	if err != nil && spec.Scratch {
		_ = os.Remove(spec.Dir)
	}
	return reply, err
}

func (h *Host) startShell(ctx context.Context, rev int, spec terminal.Spec) (TerminalReply, error) {
	if err := h.lockRevision(rev); err != nil {
		return TerminalReply{}, err
	}
	defer h.mu.Unlock()
	if ctx.Err() != nil || (!spec.Scratch && !h.space.folder.valid()) {
		return TerminalReply{}, errGone
	}
	spec.Args, spec.Env = shellCommand(spec.Program)
	id := randomID()
	if err := h.terminals.Start(id, spec); err != nil {
		if err == terminal.ErrLimit {
			return TerminalReply{}, errLimit
		}
		return TerminalReply{}, err
	}
	return TerminalReply{ID: id, Title: filepath.Base(spec.Program) + " · " + filepath.Base(spec.Dir)}, nil
}

// Terminal handles are issued exclusively to the UI, never to an agent.
func (h *Host) Terminal(ctx context.Context, r TerminalRequest) (TerminalReply, error) {
	switch r.Action {
	case "open":
		return h.newShell(ctx, r)
	case "close":
		if !h.terminals.Close(r.ID) {
			return TerminalReply{}, errGone
		}
		return TerminalReply{}, nil
	}
	tab := h.terminals.Get(r.ID)
	if tab == nil {
		return TerminalReply{}, errGone
	}
	switch r.Action {
	case "read":
		data, ended, err := tab.Poll(ctx)
		if err != nil {
			return TerminalReply{}, errGone
		}
		return TerminalReply{Data: base64.StdEncoding.EncodeToString(data), Ended: ended}, nil
	case "write":
		err := tab.Write(r.Data)
		if err == terminal.ErrLimit {
			err = errLimit
		}
		return TerminalReply{}, err
	case "resize":
		return TerminalReply{}, tab.Resize(r.Cols, r.Rows)
	default:
		return TerminalReply{}, errInvalid
	}
}
