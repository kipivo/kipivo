package main

import (
	"context"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"kipivo.local/kipivo/internal/localrpc"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func openTestCatalog(t *testing.T) (*Automations, string) {
	t.Helper()
	store, err := sqlite.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bot, err := store.Bots().EnsureDefault(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return &Automations{store: store}, bot.ID
}

func TestCatalogInvokeChecksSkillReviewAndBindingModes(t *testing.T) {
	a, bot := openTestCatalog(t)
	pkg := skills.Package{Files: []skills.File{{Path: "SKILL.md", Content: "---\nname: review-test\ndescription: Test\n---\nFixture"}}}
	review, err := a.InspectSkill(InspectSkillInput{Package: &pkg})
	if err != nil {
		t.Fatal(err)
	}
	version := PackageVersion{Name: review.Info.Name, Version: review.Info.Version}
	install := CatalogCommand{InstallSkill: &SkillInstall{Package: pkg, Reviewed: version.Version}}
	if _, err := a.Invoke("missing", install); err == nil {
		t.Fatal("accepted unknown Bot")
	}
	original := pkg.Files[0].Content
	pkg.Files[0].Content += "changed"
	if _, err := a.Invoke(bot, install); err == nil {
		t.Fatal("installed changed package")
	}
	pkg.Files[0].Content = original
	check := func(cmd CatalogCommand, enabled, automatic bool) {
		t.Helper()
		result, err := a.Invoke(bot, cmd)
		i := slices.IndexFunc(result.Skills, func(info skills.Info) bool { return info.Name == version.Name })
		if err != nil || result.RefreshFailed || result.Plugins != nil || result.Servers != nil || i < 0 ||
			result.Skills[i].Enabled != enabled || result.Skills[i].Automatic != automatic {
			t.Fatal("unexpected skill update", err)
		}
	}
	check(install, false, false)
	for _, invalid := range []CatalogCommand{
		{}, {RemoveSkill: &version, RemovePlugin: &version},
		{BindSkill: &SkillBinding{PackageVersion: version, Mode: "other"}},
		{BindSkill: &SkillBinding{PackageVersion: version, Mode: skillManual}, RemoveSkill: &version},
		{RemoveSkill: &PackageVersion{Name: version.Name, Version: "stale"}},
	} {
		if _, err := a.Invoke(bot, invalid); err == nil {
			t.Fatal("invalid command accepted")
		}
	}
	for _, mode := range []SkillMode{skillManual, skillAutomatic, skillDisabled} {
		check(CatalogCommand{BindSkill: &SkillBinding{PackageVersion: version, Mode: mode}}, mode != skillDisabled, mode == skillAutomatic)
	}
	if result, err := a.Invoke(bot, CatalogCommand{RemoveSkill: &version}); err != nil || result.RefreshFailed || slices.ContainsFunc(result.Skills, func(info skills.Info) bool { return info.Name == version.Name }) {
		t.Fatal("removed skill still listed", err)
	}
}

func TestCatalogInvokeReviewedPlugin(t *testing.T) {
	a, bot := openTestCatalog(t)
	const source = `import {Type} from "typebox";
export default function(pi) {
  pi.registerTool({name:"echo", description:"Echo input", parameters:Type.Object({text:Type.String()}),
    async execute(){return {content:[]}}});
}`
	info, err := a.InspectPlugin("bridge-test", source)
	if err != nil {
		t.Fatal(err)
	}
	version := PackageVersion{Name: info.Name, Version: info.Version}
	cmd := CatalogCommand{InstallPlugin: &PluginInstall{Name: info.Name, Source: source, Reviewed: "old"}}
	if _, err := a.Invoke(bot, cmd); err == nil {
		t.Fatal("installed unreviewed version")
	}
	cmd.InstallPlugin.Reviewed = version.Version
	result, err := a.Invoke(bot, cmd)
	if err != nil || len(result.Plugins) != 1 || result.Plugins[0].Enabled || result.Skills != nil || result.Servers != nil {
		t.Fatal("plugin was not installed disabled", err)
	}
	bind := CatalogCommand{BindPlugin: &PluginBinding{PackageVersion: version}}
	for _, enabled := range []bool{true, false} {
		if _, err := a.Invoke(bot, bind); err == nil {
			t.Fatal("missing enablement accepted")
		}
		bind.BindPlugin.Enabled = &enabled
		out, err := a.Invoke(bot, bind)
		if err != nil || len(out.Plugins) != 1 || out.Plugins[0].Enabled != enabled {
			t.Fatal("plugin activation did not round trip", err)
		}
		bind.BindPlugin.Enabled = nil
	}
	out, err := a.Invoke(bot, CatalogCommand{RemovePlugin: &version})
	if err != nil {
		t.Fatal(err)
	}
	// The daemon uses encoding/json, while MyGo uses encoding/json/v2.
	for _, encode := range []func(any) ([]byte, error){json.Marshal, func(v any) ([]byte, error) { return jsonv2.Marshal(v) }} {
		b, err := encode(out)
		if err != nil || string(b) != `{"plugins":[]}` {
			t.Fatal("empty catalog lost in transit", err)
		}
	}
}

func TestCatalogInvokeServerScopeAndRemoval(t *testing.T) {
	a, bot := openTestCatalog(t)
	if err := a.store.Bots().Create(t.Context(), storage.Bot{ID: "other", Name: "Other"}); err != nil {
		t.Fatal(err)
	}
	server := sdk.NewServer(&sdk.Implementation{Name: "catalog", Version: "1"}, nil)
	sdk.AddTool(server, &sdk.Tool{Name: "echo", Description: "Echo"}, func(context.Context, *sdk.CallToolRequest, struct{}) (*sdk.CallToolResult, any, error) {
		t.Error("discovery executed a tool")
		return nil, nil, nil
	})
	host := httptest.NewServer(sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return server }, &sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true}))
	defer host.Close()
	cmd := CatalogCommand{DiscoverServer: &ServerDiscovery{Label: "local", Endpoint: "https://example.invalid/mcp"}}
	if _, err := a.Invoke(bot, cmd); err == nil {
		t.Fatal("accepted non-loopback discovery")
	}
	cmd.DiscoverServer.Endpoint = host.URL
	out, err := a.Invoke(bot, cmd)
	if err != nil || len(out.Servers) != 1 || out.Servers[0].Enabled || out.Plugins != nil || out.Skills != nil {
		t.Fatal("discovery", err)
	}
	id := out.Servers[0].ID
	enable := CatalogCommand{EnableServer: &ServerBinding{ID: id}}
	remove := CatalogCommand{RemoveServer: &ServerRemoval{ID: id}}
	if _, err := a.Invoke(bot, enable); err == nil {
		t.Fatal("accepted missing enabled flag")
	}
	for _, enabled := range []bool{true, false} {
		enable.EnableServer.Enabled = &enabled
		if _, err := a.Invoke("other", enable); err == nil {
			t.Fatal("changed server for another bot")
		}
		out, err = a.Invoke(bot, enable)
		if err != nil || len(out.Servers) != 1 || out.Servers[0].Enabled != enabled {
			t.Fatal("toggle removed server", err)
		}
	}
	if _, err := a.Invoke("other", remove); err == nil {
		t.Fatal("removed another Bot's server")
	}
	out, err = a.Invoke(bot, remove)
	if err != nil || out.Servers == nil || len(out.Servers) != 0 {
		t.Fatal("server removal", err)
	}
}

func TestCatalogInvokeReportsCommittedWriteWhenListFails(t *testing.T) {
	a, bot := openTestCatalog(t)
	// Corrupt an unrelated catalog entry so the delete succeeds but the list fails.
	db := a.store.Plugins().DB
	if _, err := db.ExecContext(t.Context(), `INSERT INTO plugins(name,version,source,tools) VALUES ('keep','1','','invalid'),('remove','2','','[]')`); err != nil {
		t.Fatal(err)
	}
	out, err := a.Invoke(bot, CatalogCommand{RemovePlugin: &PackageVersion{Name: "remove", Version: "2"}})
	if err != nil || !out.RefreshFailed || out.Plugins != nil {
		t.Fatal("failed refresh disguised a committed deletion", err)
	}
	var left int
	if err := db.QueryRowContext(t.Context(), `SELECT count(*) FROM plugins WHERE name='remove'`).Scan(&left); err != nil || left != 0 {
		t.Fatal("missing commit", err)
	}
}

func TestCatalogRejectsAmbiguousOperationsBeforeInstallation(t *testing.T) {
	for _, transport := range []string{"native", "daemon", "forwarded"} {
		t.Run(transport, func(t *testing.T) {
			a, bot := openTestCatalog(t)
			host := workspaceHost{workspaceMount: workspaceMount{automations: *a}}
			pkg := skills.Package{Files: []skills.File{{Path: "SKILL.md", Content: "---\nname: catalog-test\ndescription: Test\n---\nFixture"}}}
			review, err := a.InspectSkill(InspectSkillInput{Package: &pkg})
			if err != nil {
				t.Fatal(err)
			}
			payload, err := json.Marshal(SkillInstall{Package: pkg, Reviewed: review.Info.Version})
			if err != nil {
				t.Fatal(err)
			}
			botJSON, err := json.Marshal(bot)
			if err != nil {
				t.Fatal(err)
			}
			invoke := func(raw string) error {
				var command CatalogCommand
				if transport != "daemon" {
					if err := jsonv2.Unmarshal([]byte(raw), &command); err != nil {
						return err
					}
				}
				if transport == "forwarded" {
					// Session middleware forwards the typed MyGo argument over v1 JSON.
					forwarded, err := json.Marshal(command)
					if err != nil {
						return err
					}
					raw = string(forwarded)
				}
				if transport != "native" {
					_, err := host.invoke(t.Context(), localrpc.Request{Method: "Automations.Invoke", Args: []json.RawMessage{botJSON, json.RawMessage(raw)}})
					return err
				}
				_, err := a.Invoke(bot, command)
				return err
			}
			install := `"skills.install":` + string(payload)
			for name, raw := range map[string]string{
				"unknown":        `{` + install + `,"plugins.update":{}}`,
				"unknown null":   `{` + install + `,"other":null}`,
				"wrong case":     `{"Skills.Install":` + string(payload) + `}`,
				"case collision": `{` + install + `,"SKILLS.INSTALL":{}}`,
				"duplicate":      `{` + install + `,` + install + `}`,
				"multiple":       `{` + install + `,"servers.remove":{}}`,
			} {
				if err := invoke(raw); err == nil {
					t.Fatalf("accepted %s operation", name)
				}
			}
			rows, err := a.ListSkills(bot)
			if err != nil || slices.ContainsFunc(rows, func(info skills.Info) bool { return info.Name == review.Info.Name }) {
				t.Fatal("rejected command changed the catalog", err)
			}
			if err := invoke(`{` + install + `}`); err != nil {
				t.Fatal("valid install rejected", err)
			}
		})
	}
}
