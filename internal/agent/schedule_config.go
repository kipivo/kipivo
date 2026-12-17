package agent

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

// Resolve outside write transactions. A configured adapter may read model
// settings from the same workspace connection.
func (m *Manager) ResolveScheduledModel(ctx context.Context, s storage.Schedule) (provider.ModelSpec, error) {
	spec, err := m.ResolveModelCapabilities(ctx, s.ProviderID, s.ModelID)
	if err != nil || spec.ModelID != s.ModelID || spec.ProviderID != s.ProviderID || s.TokenLimit < 1 {
		return provider.ModelSpec{}, apperr.New(apperr.CodeUnsupportedCapability, "schedule.model_required")
	}
	if s.RequireSearch {
		m.mu.Lock()
		reg, ok := m.toolRegistry, m.evaluator != nil && m.toolExecutor != nil
		m.mu.Unlock()
		if reg == nil || !ok || !spec.Capabilities.ToolCalls {
			return provider.ModelSpec{}, apperr.New(apperr.CodeUnsupportedCapability, "schedule.tools_required")
		}
		if tool, exists := reg.Get("web_search"); !exists || tool.Capability != tools.CapWebSearch {
			return provider.ModelSpec{}, apperr.New(apperr.CodeUnsupportedCapability, "schedule.tools_required")
		}
	}
	return spec, nil
}

// ScheduleConfig fingerprints only material inputs. Interactive tool grants,
// peers and unrelated providers do not authorize or invalidate this action.
// Run in the caller's transaction at confirmation, admission and dispatch.
func ScheduleConfig(ctx context.Context, tx storage.Tx, s storage.Schedule, spec provider.ModelSpec) (string, error) {
	bots, err := tx.Bots().ListViews(ctx, s.BotID)
	if err != nil {
		return "", err
	}
	changed := apperr.New(apperr.CodeStaleSelection, "schedule.config_changed")
	if len(bots) != 1 || bots[0].ID != s.BotID || spec.ProviderID != s.ProviderID || spec.ModelID != s.ModelID {
		return "", changed
	}
	bot := bots[0]
	searchVersion := ""
	if s.RequireSearch {
		if !spec.Capabilities.ToolCalls || !bot.ScheduledWebSearch {
			return "", apperr.New(apperr.CodeToolDenied, "schedule.grant_required")
		}
		searchVersion, err = tx.Providers().SearchVersion(ctx)
		if err != nil {
			return "", err
		}
	}
	p, err := tx.Providers().Get(ctx, s.ProviderID)
	// Built-in and explicitly registered adapters may have no DB provider.
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	settings, err := tx.Providers().ModelSettings(ctx, s.ProviderID, s.ModelID)
	manual := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	advertised := false
	if !manual {
		advertised, err = tx.Providers().AdvertisesTools(ctx, s.ProviderID, s.ModelID)
		if err != nil {
			return "", err
		}
	}
	material, err := json.Marshal([]any{"schedule-config-v1", bot.ID, bot.Revision, bot.Instructions, spec, p.Endpoint, p.CredentialRef, p.UpdatedAt, settings, manual, advertised, searchVersion})
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(material)
	hash := hex.EncodeToString(sum[:])
	if s.ConfigHash != "" && hash != s.ConfigHash {
		return "", changed
	}
	return hash, nil
}
