package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/extensions"
	"kipivo.local/kipivo/internal/mcp"
	"kipivo.local/kipivo/internal/skills"
)

type SkillInstall struct {
	Package  skills.Package `json:"package"`
	Reviewed string         `json:"reviewed"`
	Previous string         `json:"previous"`
}

type SkillMode string

const (
	skillDisabled  SkillMode = "disabled"
	skillManual    SkillMode = "manual"
	skillAutomatic SkillMode = "automatic"
)

type SkillBinding struct {
	PackageVersion
	Mode SkillMode `json:"mode"`
}

type PluginInstall struct {
	Name     string `json:"name"`
	Source   string `json:"source"`
	Reviewed string `json:"reviewed"`
	Previous string `json:"previous"`
}

type PluginBinding struct {
	PackageVersion
	Enabled *bool `json:"enabled"`
}

type ServerDiscovery struct {
	Label    string `json:"label"`
	Endpoint string `json:"endpoint"`
}

type ServerBinding struct {
	ID      string `json:"id"`
	Enabled *bool  `json:"enabled"`
}

type ServerRemoval struct {
	ID string `json:"id"`
}

// CatalogCommand is a closed set of mutations. Exactly one named payload
// travels over MyGo and the optional daemon. Inspection is always separate.
type CatalogCommand struct {
	Unknown        map[string]json.RawMessage `json:",embed"`
	InstallSkill   *SkillInstall              `json:"skills.install,omitzero"`
	BindSkill      *SkillBinding              `json:"skills.bind,omitzero"`
	RemoveSkill    *PackageVersion            `json:"skills.remove,omitzero"`
	InstallPlugin  *PluginInstall             `json:"plugins.install,omitzero"`
	BindPlugin     *PluginBinding             `json:"plugins.bind,omitzero"`
	RemovePlugin   *PackageVersion            `json:"plugins.remove,omitzero"`
	DiscoverServer *ServerDiscovery           `json:"servers.discover,omitzero"`
	EnableServer   *ServerBinding             `json:"servers.enable,omitzero"`
	RemoveServer   *ServerRemoval             `json:"servers.remove,omitzero"`
}

func (c CatalogCommand) single() bool {
	return len(c.Unknown) == 0 && exactlyOne(
		c.InstallSkill != nil, c.BindSkill != nil, c.RemoveSkill != nil,
		c.InstallPlugin != nil, c.BindPlugin != nil, c.RemovePlugin != nil,
		c.DiscoverServer != nil, c.EnableServer != nil, c.RemoveServer != nil,
	)
}

// CatalogUpdate carries only the affected list, including an empty list after
// the last removal. A refresh failure cannot undo a committed command.
type CatalogUpdate struct {
	Skills        []skills.Info           `json:"skills,omitzero"`
	Plugins       []extensions.PluginInfo `json:"plugins,omitzero"`
	Servers       []mcp.Server            `json:"servers,omitzero"`
	RefreshFailed bool                    `json:"refreshFailed,omitzero"`
}

// Invoke never resolves a method name, a host path or a shell command.
func (a *Automations) Invoke(bot string, c CatalogCommand) (CatalogUpdate, error) {
	invalid := apperr.New(apperr.CodeUnsupportedCapability, "catalog.invalid_command")
	if !c.single() || bot == "" {
		return CatalogUpdate{}, invalid
	}
	ctx := context.Background()
	if _, err := a.store.Bots().Get(ctx, bot); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return CatalogUpdate{}, apperr.New(apperr.CodeStorageUnavailable, "bot.not_found")
		}
		return CatalogUpdate{}, err
	}
	var err error
	switch {
	case c.InstallSkill != nil:
		in := c.InstallSkill
		err = a.store.Skills().InstallReviewed(ctx, in.Package, in.Reviewed, in.Previous)
	case c.BindSkill != nil:
		in := c.BindSkill
		if in.Mode != skillDisabled && in.Mode != skillManual && in.Mode != skillAutomatic {
			return CatalogUpdate{}, invalid
		}
		err = a.store.Skills().Bind(ctx, bot, in.Name, in.Version, in.Mode != skillDisabled, in.Mode == skillAutomatic)
	case c.RemoveSkill != nil:
		err = a.store.Skills().Remove(ctx, c.RemoveSkill.Name, c.RemoveSkill.Version)
	case c.InstallPlugin != nil:
		in := c.InstallPlugin
		err = a.store.Plugins().Install(ctx, in.Name, in.Source, in.Reviewed, in.Previous)
	case c.BindPlugin != nil && c.BindPlugin.Enabled != nil:
		in := c.BindPlugin
		err = a.store.Plugins().Bind(ctx, bot, in.Name, in.Version, *in.Enabled)
	case c.RemovePlugin != nil:
		err = a.store.Plugins().Remove(ctx, c.RemovePlugin.Name, c.RemovePlugin.Version)
	case c.DiscoverServer != nil:
		err = a.store.MCP().Discover(ctx, bot, c.DiscoverServer.Label, c.DiscoverServer.Endpoint)
	case c.EnableServer != nil && c.EnableServer.Enabled != nil:
		err = a.store.MCP().Configure(ctx, bot, c.EnableServer.ID, *c.EnableServer.Enabled, false)
	case c.RemoveServer != nil:
		err = a.store.MCP().Configure(ctx, bot, c.RemoveServer.ID, false, true)
	default:
		return CatalogUpdate{}, invalid
	}
	if err != nil {
		return CatalogUpdate{}, err
	}
	var result CatalogUpdate
	switch {
	case c.InstallSkill != nil || c.BindSkill != nil || c.RemoveSkill != nil:
		result.Skills, err = a.ListSkills(bot)
	case c.InstallPlugin != nil || c.BindPlugin != nil || c.RemovePlugin != nil:
		result.Plugins, err = a.ListPlugins(bot)
	default:
		result.Servers, err = a.ListServers(bot)
	}
	if err != nil {
		return CatalogUpdate{RefreshFailed: true}, nil
	}
	return result, nil
}
