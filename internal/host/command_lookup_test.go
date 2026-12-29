package host

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"kipivo/internal/corews"
)

func lookupFixture(t *testing.T) (string, string) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("PATH", "")
	bin := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(bin, 0700); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(home, "started")
	t.Setenv("KIPIVO_LOOKUP_MARKER", marker)
	if err := os.WriteFile(filepath.Join(bin, "pe"+exeSuffix), []byte("#!/bin/sh\n: > \"$KIPIVO_LOOKUP_MARKER\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
			t.Error("local lookup started the fixture")
		}
	})
	return home, bin
}

func lookupTurn(t *testing.T, question string, extraDirs ...string) *tools {
	t.Helper()
	h := reviewHost(t)
	h.space.settings.CommandSearchDirs = slices.Clone(extraDirs)
	h.space.sources.profiles = modelProfiles{{ID: "model", Name: "Sample"}}
	h.space.startChat("model")
	tr, err := h.captureTurn(TurnRequest{Question: question, referenceText: "\nReferenced file mentions unrelated-cli"}, func() {})
	if err != nil {
		t.Fatal(err)
	}
	return &tools{job: tr.job, searchDisabled: true}
}

func TestCommandLookupDesktopScope(t *testing.T) {
	home, _ := lookupFixture(t)
	cargoBin := filepath.Join(home, ".cargo", "bin")
	if slices.Contains(toolSearchDirs(), cargoBin) {
		t.Fatal("lookup widened external program discovery")
	}
	customBin := filepath.Join(home, "custom-tools", "bin")
	if err := os.MkdirAll(customBin, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(customBin, "mycli"+exeSuffix), []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, write := range []bool{false, true} {
		tool := lookupTurn(t, "本机有pe和mycli吗？which pe mycli missing-cli", customBin)
		tool.rights.write = write
		history := []corews.Message{corews.TextMessage("system", "No shell access.")}
		req, kinds := tool.turnRequest([]corews.ProviderConfig{{}}, history)
		if kinds["lookup_command"] != "lookup_command" || !strings.Contains(req.Messages[0].Content[0].Text, "lookup_command") || history[0].Content[0].Text != "No shell access." {
			t.Fatal("missing per-turn command lookup instruction or mutated history")
		}
		if !slices.ContainsFunc(req.BrokerTools, func(spec corews.ToolSpec) bool {
			return spec.Name == "lookup_command" && len(spec.Parameters.Required) == 0 &&
				len(spec.Parameters.Properties) == 2 && spec.Parameters.Properties["name"].Type == "string" &&
				spec.Parameters.Properties["names"].Type == "array" && !spec.Parameters.Extra
		}) || driverFor(tool.source).shell {
			t.Fatal("expected a metadata-only lookup without shell access")
		}
		got, err := tool.brokerCall(t.Context(), "lookup_command", json.RawMessage(`{"name":"pe"}`))
		if err != nil || got != `{"name":"pe","found":true,"location":"~/.local/bin/pe`+exeSuffix+`"}` {
			t.Fatalf("single lookup failed with write=%t, got=%q err=%v", write, got, err)
		}
		batch, err := tool.brokerCall(t.Context(), "lookup_command", json.RawMessage(`{"names":["pe","mycli","missing-cli"]}`))
		wantBatch := `{"results":[{"name":"pe","found":true,"location":"~/.local/bin/pe` + exeSuffix + `"},{"name":"mycli","found":true,"location":"custom"},{"name":"missing-cli","found":false}]}`
		if err != nil || batch != wantBatch || strings.Contains(batch, home) || strings.Contains(batch, "custom-tools") {
			t.Fatalf("batch lookup failed with write=%t, got=%q err=%v", write, batch, err)
		}
		for _, raw := range []string{
			`{}`,
			`{"name":null}`,
			`{"name":1}`,
			`{"name":"pe","names":["pe"]}`,
			`{"names":[]}`,
			`{"names":["pe","pe","pe","pe","pe","pe","pe","pe","pe"]}`,
			`{"name":"pe","args":["--help"]}`,
			`{"name":"unrelated-cli"}`,
			`{"names":["pe","unrelated-cli"]}`,
			`{"name":"p"}`,
		} {
			if data, err := tool.brokerCall(t.Context(), "lookup_command", json.RawMessage(raw)); err == nil || data != "" {
				t.Errorf("accepted invalid or unrequested lookup %s", raw)
			}
		}
	}
}

func TestCommandLookupRejectsOtherScopes(t *testing.T) {
	lookupFixture(t)
	for _, scope := range []string{"background", "terminal", sourcePiCLI, sourceCodex, sourceACP} {
		t.Run(scope, func(t *testing.T) {
			tool := lookupTurn(t, "which pe")
			switch scope {
			case "background":
				tool.background = true
			case "terminal":
				tool.runtime.terminalProfile = "dev"
			default:
				tool.source = scope
			}
			specs, _ := tool.brokerSpecs()
			if slices.ContainsFunc(specs, func(s corews.ToolSpec) bool { return s.Name == "lookup_command" }) {
				t.Fatal("lookup advertised outside built-in desktop chat")
			}
			if data, err := tool.brokerCall(t.Context(), "lookup_command", json.RawMessage(`{"name":"pe"}`)); err == nil || data != "" {
				t.Error("lookup escaped its turn scope")
			}
		})
	}
}

func TestCommandLookupNamesAndPaths(t *testing.T) {
	home, bin := lookupFixture(t)
	tool := lookupTurn(t, "which pe, which demo-cli, 有python3.12吗？找一下g++及missing-kipivo-cli")
	for _, name := range []string{"", ".", "..", ".pe", "--help", "pe --help", "pe\n", "pe;id", "pe|id", "pe*", "$PATH", "a..b", "./pe", "../pe", `bin\pe`, "/bin/pe", strings.Repeat("x", 129)} {
		raw, _ := json.Marshal(map[string]string{"name": name})
		if status, data := tool.native(t.Context(), "lookup_command", string(raw)); status != "invalid" || len(data) != 0 {
			t.Errorf("invalid name %q returned %q", name, status)
		}
	}
	check := func(name string, found bool, location string) {
		t.Helper()
		raw, _ := json.Marshal(map[string]string{"name": name})
		data, err := tool.brokerCall(t.Context(), "lookup_command", raw)
		var result struct {
			Name     string
			Found    bool
			Location string
		}
		if err != nil || json.Unmarshal([]byte(data), &result) != nil || result.Name != name || result.Found != found || result.Location != location || strings.Contains(data, home) || strings.Contains(data, "private") {
			t.Fatalf("unexpected result for %q: data=%q error=%v", name, data, err)
		}
	}
	check("missing-kipivo-cli", false, "")
	private := filepath.Join(home, "private", "bin")
	if err := os.MkdirAll(private, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", strings.Join([]string{".", "relative", private}, string(os.PathListSeparator)))
	if err := os.Mkdir(filepath.Join(private, "demo-cli"+exeSuffix), 0700); err != nil {
		t.Fatal(err)
	}
	check("demo-cli", false, "")
	for _, name := range []string{"pe", "python3.12", "g++"} {
		if err := os.WriteFile(filepath.Join(private, name+exeSuffix), []byte("private contents"), 0700); err != nil {
			t.Fatal(err)
		}
		check(name, true, "PATH")
	}
	if runtime.GOOS != "windows" {
		path := filepath.Join(private, "pe")
		if err := os.Chmod(path, 0600); err != nil {
			t.Fatal(err)
		}
		check("pe", true, "~/.local/bin/pe")
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Join(bin, "pe"), path); err != nil {
			t.Fatal(err)
		}
		check("pe", true, "PATH")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if data, err := tool.brokerCall(ctx, "lookup_command", json.RawMessage(`{"name":"pe"}`)); !errors.Is(err, errStopped) || data != "" {
		t.Fatal("cancelled lookup returned a result")
	}
}
