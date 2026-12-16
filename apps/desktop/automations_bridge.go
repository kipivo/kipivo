package main

import (
	"context"
	"os"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/extensions"
	"kipivo.local/kipivo/internal/mcp"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

// Automations is bound only through the verified workspace gate. The page
// supplies files as text and cannot request a host file read.
type Automations struct{ store *sqlite.Store }

func (a *Automations) ListSkills(bot string) ([]skills.Info, error) {
	return a.store.Skills().List(context.Background(), bot)
}
func (a *Automations) DiscoverPiResources() ([]skills.Candidate, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	return skills.Discover(home, ""), nil
}

func (a *Automations) PreviewPiResource(id string) (skills.Package, error) {
	entries, err := a.DiscoverPiResources()
	if err != nil {
		return skills.Package{}, err
	}
	for _, entry := range entries {
		if entry.ID == id {
			return entry.Package()
		}
	}
	return skills.Package{}, apperr.New(apperr.CodeUnsupportedCapability, "skill.conflict")
}

func (a *Automations) InspectSkill(pkg skills.Package) (skills.Info, error) {
	meta, _, err := skills.Parse(pkg)
	return meta, err
}
func (a *Automations) InstallSkill(pkg skills.Package, previous string) (skills.Info, error) {
	return a.store.Skills().Install(context.Background(), pkg, previous)
}
func (a *Automations) ExportSkill(name, version string) (skills.Package, error) {
	return a.store.Skills().Export(context.Background(), name, version)
}
func (a *Automations) RemoveSkill(name, version string) error {
	return a.store.Skills().Remove(context.Background(), name, version)
}
func (a *Automations) BindSkill(bot, name, version string, enabled, automatic bool) error {
	return a.store.Skills().Bind(context.Background(), bot, name, version, enabled, automatic)
}
func (a *Automations) MatchSkill(bot, text string) (skills.Selection, error) {
	return a.store.Skills().Resolve(context.Background(), bot, text, false)
}
func (a *Automations) ListServers(bot string) ([]mcp.Server, error) {
	return a.store.MCP().List(context.Background(), bot)
}
func (a *Automations) AddServer(bot, label, endpoint string) error {
	return a.store.MCP().Discover(context.Background(), bot, label, endpoint)
}
func (a *Automations) ConfigureServer(bot, id string, enabled, remove bool) error {
	return a.store.MCP().Configure(context.Background(), bot, id, enabled, remove)
}

func (a *Automations) Inbox(focus, filter string, offset int) ([]sqlite.TaskResult, error) {
	return a.store.Inbox(context.Background(), focus, filter, offset)
}
func (a *Automations) MarkRead(id string) error { return a.store.MarkRead(context.Background(), id) }
func (a *Automations) Unread() (int, error)     { return a.store.Unread(context.Background()) }

func (a *Automations) InspectPlugin(name, source string) (extensions.PluginInfo, error) {
	return extensions.InspectPlugin(context.Background(), name, source)
}
func (a *Automations) InstallPlugin(name, source, reviewed, previous string) error {
	return a.store.Plugins().Install(context.Background(), name, source, reviewed, previous)
}
func (a *Automations) ListPlugins(bot string) ([]extensions.PluginInfo, error) {
	return a.store.Plugins().List(context.Background(), bot)
}
func (a *Automations) PluginSource(name, version string) (string, error) {
	return a.store.Plugins().Source(context.Background(), name, version)
}
func (a *Automations) BindPlugin(bot, name, version string, enabled bool) error {
	return a.store.Plugins().Bind(context.Background(), bot, name, version, enabled)
}
func (a *Automations) RemovePlugin(name, version string) error {
	return a.store.Plugins().Remove(context.Background(), name, version)
}
