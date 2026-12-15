package main

import (
	"context"
	"strings"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

// BotWebPermissions summarizes the default Bot's persistent interactive web grants.
type BotWebPermissions struct {
	BotID        string `json:"botId"`
	WebSearch    bool   `json:"webSearch"`
	FetchContent bool   `json:"fetchContent"`
}

// SetBotWebPermissionInput toggles one persistent interactive capability on the default Bot.
type SetBotWebPermissionInput struct {
	Capability string `json:"capability"`
	Enabled    bool   `json:"enabled"`
}

// Permissions exposes scoped Bot capability settings over the MyGo bridge.
type Permissions struct {
	store     storage.Store
	grants    permissions.GrantStore
	evaluator *permissions.Evaluator
	initErr   error
}

func (p *Permissions) ready() (storage.Store, permissions.GrantStore, *permissions.Evaluator, error) {
	if p == nil || p.store == nil || p.grants == nil || p.evaluator == nil {
		if p != nil && p.initErr != nil {
			return nil, nil, nil, p.initErr
		}
		return nil, nil, nil, apperr.New(apperr.CodeStorageUnavailable, "storage.not_initialized")
	}
	return p.store, p.grants, p.evaluator, nil
}

func hasActiveBotGrantForTrigger(ctx context.Context, grants permissions.GrantStore, botID string, trigger storage.RunTrigger, cap tools.Capability) (bool, error) {
	list, err := grants.ListActive(ctx, botID, trigger, cap)
	if err != nil {
		return false, err
	}
	for _, g := range list {
		if g.Scope == permissions.ScopeBot && g.ScopeID == botID && g.PolicyVersion == permissions.CurrentPolicyVersion && g.RevokedAt == nil {
			return true, nil
		}
	}
	return false, nil
}

func hasActiveBotGrant(ctx context.Context, grants permissions.GrantStore, botID string, cap tools.Capability) (bool, error) {
	return hasActiveBotGrantForTrigger(ctx, grants, botID, storage.TriggerInteractive, cap)
}

// GetDefaultBotWebPermissions returns the default Bot's independent web_search and fetch_content grant states.
func (p *Permissions) GetDefaultBotWebPermissions() (BotWebPermissions, error) {
	store, grants, _, err := p.ready()
	if err != nil {
		return BotWebPermissions{}, err
	}
	ctx := context.Background()
	bot, err := store.Bots().EnsureDefault(ctx)
	if err != nil {
		return BotWebPermissions{}, err
	}
	webSearch, err := hasActiveBotGrant(ctx, grants, bot.ID, tools.CapWebSearch)
	if err != nil {
		return BotWebPermissions{}, err
	}
	fetchContent, err := hasActiveBotGrant(ctx, grants, bot.ID, tools.CapFetchContent)
	if err != nil {
		return BotWebPermissions{}, err
	}
	return BotWebPermissions{
		BotID:        bot.ID,
		WebSearch:    webSearch,
		FetchContent: fetchContent,
	}, nil
}

// SetDefaultBotWebPermission enables or revokes one persistent interactive web capability for the default Bot.
func (p *Permissions) SetDefaultBotWebPermission(in SetBotWebPermissionInput) (BotWebPermissions, error) {
	store, grants, eval, err := p.ready()
	if err != nil {
		return BotWebPermissions{}, err
	}
	var cap tools.Capability
	switch strings.TrimSpace(in.Capability) {
	case string(tools.CapWebSearch):
		cap = tools.CapWebSearch
	case string(tools.CapFetchContent):
		cap = tools.CapFetchContent
	default:
		return BotWebPermissions{}, apperr.New(apperr.CodeUnsupportedCapability, "permissions.unsupported_capability")
	}

	ctx := context.Background()
	bot, err := store.Bots().EnsureDefault(ctx)
	if err != nil {
		return BotWebPermissions{}, err
	}

	if in.Enabled {
		active, err := hasActiveBotGrant(ctx, grants, bot.ID, cap)
		if err != nil {
			return BotWebPermissions{}, err
		}
		if !active {
			if err := eval.ResolveApproval(ctx, permissions.ResolveInput{
				BotID:        bot.ID,
				Trigger:      storage.TriggerInteractive,
				Capabilities: []tools.Capability{cap},
				Choice:       permissions.ChoiceAllowBot,
			}); err != nil {
				return BotWebPermissions{}, err
			}
		}
	} else {
		if err := eval.RevokeBotCapability(ctx, bot.ID, storage.TriggerInteractive, cap); err != nil {
			return BotWebPermissions{}, err
		}
	}

	return p.GetDefaultBotWebPermissions()
}
