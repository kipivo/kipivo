package host

import (
	"context"

	acp "github.com/coder/acp-go-sdk"
)

// Writes and commands require their own approval, even if the agent already
// asked for tool permission. A dialog can outlive the requesting prompt.
func (a *externalAgent) confirmAction(ctx context.Context, kind, detail string) error {
	if a.dialogs.Confirm == nil || !a.dialogs.Confirm(ctx, kind, a.locale, a.cwd, detail) {
		return errAccess
	}
	if ctx.Err() != nil {
		return errStopped
	}
	return nil
}

// The native dialog offers a one-time choice. A persistent option cannot stand
// in for a missing one-time option, even when both have the same label.
type acpChoices struct {
	allow, reject acp.PermissionOptionId
}

func oneTimeOptions(options []acp.PermissionOption) acpChoices {
	var choices acpChoices
	seen := make(map[acp.PermissionOptionId]bool, len(options))
	for _, option := range options {
		id := option.OptionId
		if id == "" || seen[id] {
			return acpChoices{}
		}
		seen[id] = true
		switch {
		case option.Kind == acp.PermissionOptionKindAllowOnce && choices.allow == "":
			choices.allow = id
		case option.Kind == acp.PermissionOptionKindRejectOnce && choices.reject == "":
			choices.reject = id
		}
	}
	return choices
}

func cancelled() acp.RequestPermissionResponse {
	return acp.RequestPermissionResponse{Outcome: acp.RequestPermissionOutcome{Cancelled: &acp.RequestPermissionOutcomeCancelled{}}}
}

func (choices acpChoices) response(approved bool) acp.RequestPermissionResponse {
	id := choices.reject
	if approved {
		id = choices.allow
	}
	if id == "" {
		return cancelled()
	}
	return acp.RequestPermissionResponse{Outcome: acp.RequestPermissionOutcome{Selected: &acp.RequestPermissionOutcomeSelected{OptionId: id}}}
}

func acpPermissionTitle(tool acp.ToolCallUpdate) string {
	title, _ := tool.Title.Value()
	if title == "" {
		title = "Run this tool?"
	}
	if kind, ok := tool.Kind.Value(); ok && kind != "" {
		title += " (" + string(kind) + ")"
	}
	return title
}

func (a *externalAgent) RequestPermission(ctx context.Context, r acp.RequestPermissionRequest) (acp.RequestPermissionResponse, error) {
	ctx, cancel, err := a.requestContext(ctx, r.SessionId)
	if err != nil {
		return cancelled(), nil
	}
	defer cancel()
	choices := oneTimeOptions(r.Options)
	if a.dialogs.Confirm == nil || choices.allow == "" {
		return cancelled(), nil
	}
	approved := a.dialogs.Confirm(ctx, "acp-permission", a.locale, a.cwd, acpPermissionTitle(r.ToolCall))
	if ctx.Err() != nil {
		return cancelled(), nil
	}
	return choices.response(approved), nil
}
