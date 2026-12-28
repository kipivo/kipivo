package host

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	acp "github.com/coder/acp-go-sdk"
)

func TestACPTerminalShutdown(t *testing.T) {
	a := &externalAgent{id: "one"}
	defer a.terminals.close()
	cmd := exec.Command("/bin/sleep", "30")
	groupProcess(cmd)
	term := &acpTerminal{cmd: cmd, done: make(chan struct{})}
	id, err := a.terminals.start(t.Context(), term)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ReleaseTerminal(t.Context(), acp.ReleaseTerminalRequest{SessionId: "other", TerminalId: id}); err != errInvalid {
		t.Fatal("another session could release the terminal")
	}
	if a.terminal("one", id) != term || a.terminal("other", id) != nil {
		t.Fatal("incorrect terminal ownership")
	}
	a.terminals.close()
	select {
	case <-term.done:
	case <-time.After(3 * time.Second):
		t.Fatal("session shutdown left a child running")
	}
	if _, err := a.terminals.start(t.Context(), term); err != errStopped || a.terminal("one", id) != nil {
		t.Fatal("closed terminal registry accepted another command")
	}
}

func TestACPTerminalValidatesBeforeApproval(t *testing.T) {
	a := &externalAgent{cwd: t.TempDir(), id: "one", prompt: &acpPrompt{ctx: t.Context()}}
	var prompts []string
	a.dialogs.Confirm = func(_ context.Context, kind, _, dir, detail string) bool {
		if kind != "acp-shell" || dir != a.cwd {
			t.Fatal("incorrect command approval context")
		}
		prompts = append(prompts, detail)
		return false
	}
	for _, r := range []acp.CreateTerminalRequest{
		{SessionId: a.id},
		{SessionId: a.id, Command: "ls", Cwd: acp.Ptr(t.TempDir())},
		{SessionId: a.id, Command: "ls", Args: make([]string, 257)},
		{SessionId: a.id, Command: "ls", Args: []string{"-a"}, Cwd: &a.cwd},
	} {
		if _, err := a.CreateTerminal(t.Context(), r); err != errAccess {
			t.Fatalf("expected rejected command, got %v", err)
		}
	}
	if len(a.terminals.items) != 0 {
		t.Fatal("denial must not start a terminal")
	}
	if runtime.GOOS == "darwin" {
		if len(prompts) != 1 || prompts[0] != "ls -a" {
			t.Fatal("only a valid command may prompt")
		}
	} else if len(prompts) != 0 {
		t.Fatal("cannot offer terminal approval on a platform without a sandbox")
	}
}

func TestACPPermissionIsOneTimeOnly(t *testing.T) {
	allow := acp.PermissionOption{OptionId: "yes", Kind: acp.PermissionOptionKindAllowOnce}
	reject := acp.PermissionOption{OptionId: "no", Kind: acp.PermissionOptionKindRejectOnce}
	always := acp.PermissionOption{OptionId: "always", Kind: acp.PermissionOptionKindAllowAlways}
	never := acp.PermissionOption{OptionId: "never", Kind: acp.PermissionOptionKindRejectAlways}
	ambiguous := acp.PermissionOption{OptionId: "yes", Kind: acp.PermissionOptionKindAllowAlways}
	other := acp.PermissionOption{OptionId: "other", Kind: acp.PermissionOptionKindAllowOnce}
	for _, tc := range []struct {
		name           string
		options        []acp.PermissionOption
		accept, prompt bool
		selected       acp.PermissionOptionId
	}{
		{"approve once", []acp.PermissionOption{always, allow, never, reject}, true, true, "yes"},
		{"first of two one-time approvals", []acp.PermissionOption{allow, other}, true, true, "yes"},
		{"reject once", []acp.PermissionOption{always, allow, never, reject}, false, true, "no"},
		{"no one-time approval", []acp.PermissionOption{always, reject}, true, false, ""},
		{"no one-time rejection", []acp.PermissionOption{allow, never}, false, true, ""},
		{"ambiguous id", []acp.PermissionOption{allow, ambiguous}, true, false, ""},
		{"late duplicate", []acp.PermissionOption{allow, reject, always, always}, true, false, ""},
		{"empty id", []acp.PermissionOption{{Kind: acp.PermissionOptionKindAllowOnce}}, true, false, ""},
		{"no options", nil, true, false, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := &externalAgent{id: "one", prompt: &acpPrompt{ctx: t.Context()}}
			prompted := false
			a.dialogs.Confirm = func(context.Context, string, string, string, string) bool {
				prompted = true
				return tc.accept
			}
			reply, err := a.RequestPermission(t.Context(), acp.RequestPermissionRequest{SessionId: a.id, Options: tc.options})
			if err != nil || prompted != tc.prompt {
				t.Errorf("unexpected permission prompt or error, prompted=%t err=%v", prompted, err)
			}
			if tc.selected == "" {
				if reply.Outcome.Cancelled == nil || reply.Outcome.Selected != nil {
					t.Fatal("selected a persistent or ambiguous decision")
				}
			} else if reply.Outcome.Selected == nil || reply.Outcome.Selected.OptionId != tc.selected {
				t.Fatal("did not return the matching one-time option")
			}
		})
	}
}

func TestACPPermissionDialog(t *testing.T) {
	a := &externalAgent{id: "one", prompt: &acpPrompt{ctx: t.Context()}, cwd: t.TempDir(), locale: "en"}
	for _, tc := range []struct {
		tool acp.ToolCallUpdate
		want string
	}{
		{acp.ToolCallUpdate{}, "Run this tool?"},
		{acp.ToolCallUpdate{Title: acp.PatchSet("Inspect"), Kind: acp.PatchSet(acp.ToolKind("read"))}, "Inspect (read)"},
	} {
		a.dialogs.Confirm = func(_ context.Context, kind, locale, dir, detail string) bool {
			return kind == "acp-permission" && locale == "en" && dir == a.cwd && detail == tc.want
		}
		r, err := a.RequestPermission(t.Context(), acp.RequestPermissionRequest{
			SessionId: a.id, ToolCall: tc.tool,
			Options: []acp.PermissionOption{{OptionId: "once", Kind: acp.PermissionOptionKindAllowOnce}},
		})
		if err != nil || r.Outcome.Selected == nil || r.Outcome.Selected.OptionId != "once" {
			t.Fatal("the prompt did not describe the requested action")
		}
	}
}

func TestACPConsentBelongsToOnePrompt(t *testing.T) {
	for _, kind := range []string{"acp-permission", "acp-write", "acp-shell"} {
		t.Run(kind, func(t *testing.T) {
			first, stop := context.WithCancel(t.Context())
			defer stop()
			a := &externalAgent{cwd: t.TempDir(), id: "one", prompt: &acpPrompt{ctx: first}}
			called := false
			a.dialogs.Confirm = func(ctx context.Context, action, _, _, _ string) bool {
				if action != kind {
					t.Fatal("unexpected approval request")
				}
				called = true
				// The next prompt is already active when the old dialog returns.
				stop()
				a.prompt = &acpPrompt{ctx: t.Context()}
				if ctx.Err() == nil {
					t.Fatal("approval survived the end of its prompt")
				}
				return true
			}
			switch kind {
			case "acp-permission":
				reply, err := a.RequestPermission(t.Context(), acp.RequestPermissionRequest{
					SessionId: a.id,
					Options:   []acp.PermissionOption{{OptionId: "once", Kind: acp.PermissionOptionKindAllowOnce}},
				})
				if err != nil || reply.Outcome.Cancelled == nil {
					t.Fatal("late permission accepted")
				}
			case "acp-write":
				file := filepath.Join(a.cwd, "sample")
				_, err := a.WriteTextFile(t.Context(), acp.WriteTextFileRequest{SessionId: a.id, Path: file, Content: "late"})
				if _, statErr := os.Stat(file); err != errStopped || !os.IsNotExist(statErr) {
					t.Fatal("late file approval accepted")
				}
			case "acp-shell":
				_, err := a.CreateTerminal(t.Context(), acp.CreateTerminalRequest{SessionId: a.id, Command: "/usr/bin/true"})
				if runtime.GOOS != "darwin" {
					if err != errAccess || called || len(a.terminals.items) != 0 {
						t.Fatal("unsandboxed terminal must be denied before approval")
					}
					return
				}
				if err != errStopped || len(a.terminals.items) != 0 {
					t.Fatal("late terminal approval accepted")
				}
			}
			if !called {
				t.Fatal("missing dialog")
			}
		})
	}
}
