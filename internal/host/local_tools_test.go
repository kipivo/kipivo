package host

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func toolFixture(t *testing.T) (Runtime, string) {
	t.Helper()
	home := t.TempDir()
	bin := filepath.Join(home, ".bun", "bin")
	if err := os.MkdirAll(bin, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("PATH", bin)
	return Runtime{Profile: filepath.Join(home, ".kipivo", "test")}, bin
}

func toolsHost(t *testing.T, r Runtime) *Host {
	t.Helper()
	h := localTestHost(r, Dialogs{})
	t.Cleanup(h.Close)
	h.space.startChat(h.space.defaultSourceID())
	return h
}

func lookupTool(t *testing.T, h *Host, id string) LocalTool {
	t.Helper()
	tools, err := h.LocalTools(h.space.version)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(tools)
	if err != nil || strings.Contains(string(raw), "/") || strings.Contains(string(raw), "\\") {
		t.Fatal("tool listing exposed a path")
	}
	for _, tool := range tools {
		if tool.ID == id {
			return tool
		}
	}
	t.Fatalf("missing tool %s", id)
	return LocalTool{}
}

func TestLocalToolsDiscoveryAndOptIn(t *testing.T) {
	r, bin := toolFixture(t)
	r.Pi = filepath.Join(bin, "missing-pi"+exeSuffix)
	h := toolsHost(t, r)
	rev := h.space.version
	if got := lookupTool(t, h, "pi"); got.Installed || got.Enabled {
		t.Fatal("missing override treated as an installed program")
	}
	if _, err := h.LocalTools(rev - 1); err != errGone {
		t.Fatal("stale panel read succeeded")
	}
	file := filepath.Join(bin, "codex"+exeSuffix)
	if err := os.WriteFile(file, []byte("#!/bin/sh\ntouch \"$HOME/ran\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if got := lookupTool(t, h, "codex"); !got.Installed || got.Enabled || h.space.version != rev || h.space.current.Source != "" {
		t.Fatal("detection must be read-only")
	}
	for _, action := range []string{"enable-pi", "enable-" + file, "enable-../codex", "discover"} {
		if _, err := h.ConfigureTools(t.Context(), rev, action, "en"); err == nil {
			t.Fatalf("accepted invalid or unavailable tool %q", action)
		}
	}
	state, err := h.ConfigureTools(t.Context(), rev, "enable-codex", "en")
	if err != nil || state.Active.Source != "codex" || state.Pi != "" || h.space.externalApproved {
		t.Fatalf("enable failed or granted permission: %v", err)
	}
	if _, err := os.Stat(filepath.Join(os.Getenv("HOME"), "ran")); !os.IsNotExist(err) {
		t.Fatal("executable ran during detection or activation")
	}
	reopened := toolsHost(t, r)
	if got := lookupTool(t, reopened, "codex"); !got.Enabled || !got.Installed || reopened.space.externalApproved {
		t.Fatal("reopening must remember only the selection")
	}
	if err := os.WriteFile(file, []byte("changed"), 0700); err != nil {
		t.Fatal(err)
	}
	if got := lookupTool(t, reopened, "codex"); got.Enabled || !got.Installed || !got.NeedsConfirmation || reopened.snapshot().Codex != "" {
		t.Fatal("refresh silently trusted a replacement executable")
	}
	if _, err := reopened.ConfigureTools(t.Context(), reopened.space.version, "remove-codex", "en"); err != nil {
		t.Fatal(err)
	}
	if got := lookupTool(t, toolsHost(t, r), "codex"); got.Enabled || !got.Installed {
		t.Fatal("disabled tool should remain detected after restart")
	}
}

func TestLocalToolsKeepActiveSessionAndRequireAdapterSelection(t *testing.T) {
	r, bin := toolFixture(t)
	for _, name := range []string{"codex", "pi", "codex-acp", "claude-agent-acp", "unrelated-acp"} {
		if err := os.WriteFile(filepath.Join(bin, name+exeSuffix), []byte("fixture"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	h := toolsHost(t, r)
	h.space.sources.profiles = []Profile{{ID: "builtin", Name: "Local"}}
	h.space.startChat("builtin")
	current := h.space.current
	worker := &waitingSession{}
	worker.connect(t, h)
	h.space.permissions.write = true
	for _, id := range []string{"pi", "codex", "codex-acp"} {
		tool := lookupTool(t, h, id)
		if !tool.Installed {
			t.Fatal("tool missing")
		}
		next, err := h.ConfigureTools(t.Context(), h.space.version, "enable-"+id, "en")
		if err != nil || !next.AllowWrite || h.space.current != current || worker.closed || !h.space.sources.programs[tool.Source].trusted() {
			t.Fatalf("enabling %s disturbed the active model: %v", id, err)
		}
	}
	if _, err := h.ConfigureTools(t.Context(), h.space.version, "enable-claude-agent-acp", "en"); err == nil {
		t.Fatal("switched an already enabled adapter")
	}
	s, err := h.External(t.Context(), h.space.version, "en", true)
	if err != nil || s.External != "" || !lookupTool(t, h, "claude-agent-acp").Installed {
		t.Fatal("unavailable adapter after disconnect")
	}
	if _, err = h.ConfigureTools(t.Context(), s.Revision, "enable-unrelated-acp", "en"); err == nil {
		t.Fatal("arbitrary executable accepted as an adapter")
	}
}

func TestMissingAdapterOnlyRediscoversTheSameKnownCommand(t *testing.T) {
	r, bin := toolFixture(t)
	adapter := "codex-acp" + exeSuffix
	original := filepath.Join(bin, adapter)
	if err := os.WriteFile(original, []byte("old"), 0700); err != nil {
		t.Fatal(err)
	}
	h := toolsHost(t, r)
	if _, err := h.ConfigureTools(t.Context(), h.space.version, "enable-codex-acp", "en"); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(original); err != nil {
		t.Fatal(err)
	}
	replacement := t.TempDir()
	t.Setenv("PATH", replacement)
	if err := os.WriteFile(filepath.Join(replacement, "claude-agent-acp"+exeSuffix), []byte("unrelated"), 0700); err != nil {
		t.Fatal(err)
	}
	if r.detectTool([]string{replacement}, sourceACP).path != "" {
		t.Fatal("fell back to a different adapter")
	}
	moved := filepath.Join(replacement, adapter)
	if err := os.WriteFile(moved, []byte("new"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, host := range []*Host{h, toolsHost(t, r)} {
		tool := lookupTool(t, host, sourceACP)
		if tool.Enabled || !tool.Installed || !tool.NeedsConfirmation || host.snapshot().External != "" {
			t.Fatal("expected a disconnected adapter with a reconnect action")
		}
	}
	if r.programChoice(sourceACP).Path != original {
		t.Fatal("discovery changed a saved choice")
	}
	if _, err := h.ConfigureTools(t.Context(), h.space.version, "enable-acp", "en"); err != nil {
		t.Fatal(err)
	}
	if choice := r.programChoice(sourceACP); choice.Path != moved || !r.loadProgram(sourceACP).trusted() {
		t.Fatal("explicit reconnection did not pin the new adapter")
	}
	r.External = original
	if r.detectTool([]string{replacement}, sourceACP).path != "" {
		t.Fatal("missing override fell back to PATH")
	}
	r.External = ""
	custom := "custom-command" + exeSuffix
	if err := os.WriteFile(filepath.Join(replacement, custom), []byte("other"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := r.saveProgram(sourceACP, programChoice{Path: filepath.Join(bin, custom)}); err != nil {
		t.Fatal(err)
	}
	if r.detectTool([]string{replacement}, sourceACP).path != "" {
		t.Fatal("custom unlisted program fell back to PATH")
	}
}

func TestLocalToolUpgradeRequiresExplicitReconnect(t *testing.T) {
	for _, alias := range []bool{false, true} {
		name := "replacement"
		if alias {
			name = "symlink"
		}
		t.Run(name, func(t *testing.T) {
			r, bin := toolFixture(t)
			entry := filepath.Join(bin, "pi"+exeSuffix)
			install := func(target string) {
				t.Helper()
				path := entry
				if alias {
					path = filepath.Join(bin, target+exeSuffix)
				}
				if err := os.WriteFile(path, []byte(target), 0700); err != nil {
					t.Fatal(err)
				}
				if alias {
					if err := os.Symlink(path, entry); err != nil {
						t.Skipf("symbolic links unavailable: %v", err)
					}
				}
			}
			install("first")
			h := toolsHost(t, r)
			configure := func(h *Host) State {
				t.Helper()
				s, err := h.ConfigureTools(t.Context(), h.space.version, "enable-pi", "en")
				if err != nil || s.Pi == "" {
					t.Fatal("cannot connect", err)
				}
				return s
			}
			configure(h)
			active := h.space.current
			active.messages = []Exchange{{Question: "private"}}
			if err := os.Rename(entry, entry+".previous"); err != nil {
				t.Fatal(err)
			}
			install("second")
			for _, host := range []*Host{h, toolsHost(t, r)} {
				before := host.space.version
				status := lookupTool(t, host, "pi")
				if !status.Installed || status.Enabled || !status.NeedsConfirmation || status.Program != "" ||
					host.snapshot().Pi != "" || host.space.sources.label(sourcePiCLI) != "" || host.space.version != before {
					t.Fatal("upgrade was silently accepted or not detected", status)
				}
			}
			next := configure(h)
			if active.Source != sourceDetached || next.Active.ID == active.ID || len(next.Messages) != 0 || h.space.externalApproved {
				t.Fatal("reconnect reused another executable's conversation or grant")
			}
			if reloaded := toolsHost(t, r); !lookupTool(t, reloaded, "pi").Enabled || reloaded.snapshot().Pi != next.Pi {
				t.Fatal("reconnect did not persist the new identity")
			}
		})
	}
}

func TestLocalToolsDesktopOnly(t *testing.T) {
	r, bin := toolFixture(t)
	r.terminalProfile = "prod"
	r.Codex = filepath.Join(bin, "codex"+exeSuffix)
	if err := os.WriteFile(r.Codex, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	h := toolsHost(t, r)
	if _, err := h.LocalTools(h.space.version); err != errInvalid {
		t.Fatal("terminal enumerated desktop tools")
	}
	if _, err := h.ConfigureTools(t.Context(), h.space.version, "enable-codex", "en"); err != errInvalid {
		t.Fatal("terminal enabled an external program")
	}
	if _, err := h.External(t.Context(), h.space.version, "en", false); err != errInvalid {
		t.Fatal("terminal requested an ACP picker")
	}
}

func TestLocalToolSearchSkipsUnsafeDirectories(t *testing.T) {
	_, bin := toolFixture(t)
	local := filepath.Join(bin, "node_modules", ".bin")
	if err := os.MkdirAll(local, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(local, "pi"+exeSuffix), []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", strings.Join([]string{"", ".", local + string(filepath.Separator), bin}, string(os.PathListSeparator)))
	for _, list := range [][]string{toolSearchDirs(), filepath.SplitList(strings.TrimPrefix(acpProcessEnv()[0], "PATH=")), filepath.SplitList(strings.TrimPrefix(toolEnv(job{})[0], "PATH="))} {
		if !slices.Contains(list, bin) {
			t.Fatal("lost the user installation directory")
		}
		for _, dir := range list {
			if !filepath.IsAbs(dir) || filepath.Clean(dir) == local {
				t.Fatal("project executable directory included in local tool lookup")
			}
		}
	}
}

func TestLocalToolsFinderAndMissingExecutable(t *testing.T) {
	r, bin := toolFixture(t)
	t.Setenv("PATH", "")
	nodeBin := filepath.Join(os.Getenv("HOME"), ".nvm", "versions", "node", "v22.10.0", "bin")
	if err := os.MkdirAll(nodeBin, 0700); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{filepath.Join(bin, "pi"+exeSuffix), filepath.Join(nodeBin, "codex"+exeSuffix)} {
		if err := os.WriteFile(file, []byte("fixture"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	h := toolsHost(t, r)
	for _, id := range []string{"pi", "codex"} {
		if got := lookupTool(t, h, id); !got.Installed || got.Enabled {
			t.Fatalf("expected an available %s without a shell PATH", id)
		}
	}
	r.Pi = filepath.Join(bin, "other"+exeSuffix)
	h = toolsHost(t, r)
	if err := os.WriteFile(r.Pi, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	if !lookupTool(t, h, "pi").Installed {
		t.Fatal("new executable was not detected")
	}
	if err := os.Remove(r.Pi); err != nil {
		t.Fatal(err)
	}
	if _, err := h.ConfigureTools(t.Context(), h.space.version, "enable-pi", "en"); err != errCLI {
		t.Fatal("activation did not recheck the executable")
	}
}

func TestLocalToolsCustomChoiceAndOverrides(t *testing.T) {
	r, bin := toolFixture(t)
	file := filepath.Join(bin, "custom-agent"+exeSuffix)
	if err := os.WriteFile(file, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	h := toolsHost(t, r)
	h.dialogs.Pick = func(context.Context, bool, string) (string, error) { return file, nil }
	for _, remove := range []bool{false, true} {
		if _, err := h.External(t.Context(), h.space.version, "en", remove); err != nil {
			t.Fatal(err)
		}
	}
	h = toolsHost(t, r)
	if got := lookupTool(t, h, "acp"); got.Enabled || !got.Installed || got.Name != filepath.Base(file) {
		t.Fatal("lost disabled custom adapter")
	}
	if _, err := h.ConfigureTools(t.Context(), h.space.version, "enable-acp", "en"); err != nil {
		t.Fatal(err)
	}
	r.Codex = file
	h = toolsHost(t, r)
	if _, err := h.ConfigureTools(t.Context(), h.space.version, "remove-codex", "en"); err != nil {
		t.Fatal(err)
	}
	h = toolsHost(t, r)
	if got := lookupTool(t, h, "codex"); got.Enabled || !got.Installed {
		t.Fatal("launch override bypassed the off switch")
	}
	if _, err := h.ConfigureTools(t.Context(), h.space.version, "enable-codex", "en"); err != nil {
		t.Fatal(err)
	}
	r.Codex = ""
	if choice := r.programChoice("codex"); choice.Path != "" || choice.Disabled {
		t.Fatal("launch override was persisted")
	}
}

func TestLocalToolsPreserveDetachedHistoryAndHandleStoreFailure(t *testing.T) {
	r, bin := toolFixture(t)
	if err := os.WriteFile(filepath.Join(bin, "pi"+exeSuffix), []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	h := toolsHost(t, r)
	h.space.startChat(sourceDetached)
	current := h.space.current
	current.messages = []Exchange{{Answer: "history"}}
	s, err := h.ConfigureTools(t.Context(), h.space.version, "enable-pi", "en")
	if err != nil || h.space.current != current || s.Active.Source != sourceDetached {
		t.Fatal("enabling a tool left a detached conversation")
	}
	h.runtime.Profile = "relative"
	if _, err := h.ConfigureTools(t.Context(), s.Revision, "remove-pi", "en"); err != errStore || h.space.version != s.Revision || h.space.sources.programs[sourcePiCLI].path == "" {
		t.Fatal("failed preference write changed the workspace")
	}
}

func TestLocalToolsPickCommandSearchDirAndDiscover(t *testing.T) {
	r, _ := toolFixture(t)
	t.Setenv("PATH", "")
	customBin := filepath.Join(t.TempDir(), "custom-cli-bin")
	if err := os.MkdirAll(customBin, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(customBin, "codex"+exeSuffix), []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	h := toolsHost(t, r)
	if lookupTool(t, h, "codex").Installed {
		t.Fatal("codex unexpectedly detected before adding custom search dir")
	}
	h.dialogs.Pick = func(_ context.Context, folder bool, _ string) (string, error) {
		if !folder {
			t.Error("expected folder picker for pick-command-dir")
		}
		return customBin, nil
	}
	state, err := h.ConfigureTools(t.Context(), h.space.version, "pick-command-dir", "en")
	if err != nil || !slices.Equal(state.Settings.CommandSearchDirs, []string{customBin}) {
		t.Fatalf("pick-command-dir failed: dirs=%v err=%v", state.Settings.CommandSearchDirs, err)
	}
	if !lookupTool(t, h, "codex").Installed {
		t.Fatal("codex not detected after adding custom search dir")
	}
	if _, err := h.ConfigureTools(t.Context(), state.Revision, "enable-codex", "en"); err != nil {
		t.Fatalf("enable-codex failed from custom dir: %v", err)
	}
}
