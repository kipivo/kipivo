package main

import (
	"context"
	"strings"

	"kipivo/internal/i18n"
	"kipivo/internal/window"
)

// native is the runtime's system shell: the picker, the confirmation prompts
// and the browser the device sign-in page opens in.
var native = window.Native(appName)

func pick(ctx context.Context, folder bool, locale string) (string, error) {
	labels := i18n.ForNative(locale)
	title := labels.Executable
	if folder {
		title = labels.Folder
	}
	return native.Open(ctx, folder, title)
}

// Only known actions may open a native confirmation. Dynamic content is data.
func dialogPrompt(kind, locale, extra string) (i18n.Prompt, bool) {
	labels := i18n.ForNative(locale)
	var p i18n.Prompt
	switch kind {
	case "merge":
		p = labels.Merge
	case "signin":
		p = labels.Signin
	case "signout":
		p = labels.Signout
	case "import-history":
		p = labels.ImportHistory
	case "move-tasks":
		p = labels.MoveTasks
	case "task":
		p = labels.Task
	case "routine":
		p = labels.Routine
	case "task-worktree":
		p = labels.TaskWorktree
	case "task-remove":
		p = labels.TaskRemove
	case "task-forget-copy":
		p = labels.TaskForgetCopy
	case "cli":
		p = labels.Cli
	case "codex-write":
		p = labels.CodexWrite
	case "pi-write":
		p = labels.PiWrite
	case "shell":
		p = labels.Shell
	case "apply":
		p = labels.Apply
	case "history":
		p = labels.History
	case "forget":
		p = labels.Forget
	case "reopen":
		p = labels.Reopen
	case "switch":
		p = labels.Switch
	case "write":
		p = labels.Write
	case "browser":
		p = labels.Browser
	case "external":
		p = labels.External
	case "acp-permission":
		p = labels.AcpPermission
	case "acp-write":
		p = labels.AcpWrite
	case "acp-shell":
		p = labels.AcpShell
	case "reset-settings":
		p = labels.ResetSettings
	case "clear-tasks":
		p = labels.ClearTasks
	default:
		return i18n.Prompt{}, false
	}
	p.Detail = strings.ReplaceAll(p.Detail, "{extra}", extra)
	return p, true
}

func confirm(ctx context.Context, kind, locale, folder, extra string) bool {
	if ctx.Err() != nil {
		return false
	}
	text, ok := dialogPrompt(kind, locale, extra)
	if !ok {
		return false
	}
	accepted, err := native.Ask(ctx, text.Title, text.Detail+"\n\n"+folder, text.Accept, i18n.ForNative(locale).Cancel)
	return err == nil && ctx.Err() == nil && accepted
}
