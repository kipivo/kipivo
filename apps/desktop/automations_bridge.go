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
type Automations struct {
	store   *sqlite.Store
	changed func(string)
}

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

func (a *Automations) piResource(id string) (skills.Package, error) {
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

type PackageVersion struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

// InspectSkillInput identifies exactly one source. A discovery ID is opaque and
// must still resolve under one of the allowed roots at inspection time.
type InspectSkillInput struct {
	Package    *skills.Package `json:"package,omitempty"`
	ResourceID string          `json:"resourceId,omitempty"`
	Installed  *PackageVersion `json:"installed,omitempty"`
}

type SkillInspection struct {
	Info    skills.Info     `json:"info"`
	Package *skills.Package `json:"package,omitempty"`
}

// InspectSkill never installs or enables a package. Only send the reviewed
// files back when the page did not already supply them.
func (a *Automations) InspectSkill(in InspectSkillInput) (SkillInspection, error) {
	var pkg skills.Package
	var err error
	switch {
	case in.Package != nil && in.Installed == nil && in.ResourceID == "":
		pkg = *in.Package
	case in.Package == nil && in.Installed == nil && in.ResourceID != "":
		pkg, err = a.piResource(in.ResourceID)
	case in.Package == nil && in.Installed != nil && in.ResourceID == "" && in.Installed.Name != "" && in.Installed.Version != "":
		pkg, err = a.store.Skills().Export(context.Background(), in.Installed.Name, in.Installed.Version)
	default:
		return SkillInspection{}, apperr.New(apperr.CodeUnsupportedCapability, "skill.invalid_package")
	}
	if err != nil {
		return SkillInspection{}, err
	}
	info, _, err := skills.Parse(pkg)
	if err != nil {
		return SkillInspection{}, err
	}
	if in.Installed != nil && (info.Name != in.Installed.Name || info.Version != in.Installed.Version) {
		return SkillInspection{}, apperr.New(apperr.CodeUnsupportedCapability, "skill.conflict")
	}
	result := SkillInspection{Info: info}
	if in.Package == nil {
		result.Package = &pkg
	}
	return result, nil
}

func (a *Automations) MatchSkill(bot, text string) (skills.Selection, error) {
	return a.store.Skills().Resolve(context.Background(), bot, text, false)
}
func (a *Automations) ListServers(bot string) ([]mcp.Server, error) {
	return a.store.MCP().List(context.Background(), bot)
}

func (a *Automations) InboxPage(focus, filter string, offset int) (sqlite.InboxPage, error) {
	return a.store.InboxPage(context.Background(), focus, filter, offset)
}
func (a *Automations) MarkRead(id string) error {
	if err := a.store.MarkRead(context.Background(), id); err != nil {
		return err
	}
	if a.changed != nil {
		a.changed(id)
	}
	return nil
}

func (a *Automations) InspectPlugin(name, source string) (extensions.PluginInfo, error) {
	return extensions.InspectPlugin(context.Background(), name, source)
}
func (a *Automations) ListPlugins(bot string) ([]extensions.PluginInfo, error) {
	return a.store.Plugins().List(context.Background(), bot)
}
func (a *Automations) PluginSource(name, version string) (string, error) {
	return a.store.Plugins().Source(context.Background(), name, version)
}
