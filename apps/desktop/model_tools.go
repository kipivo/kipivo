package main

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// EnableModelTools is an explicit, potentially billable check. The caller may
// select a configured model, never the endpoint, test data or tools to run.
func (p *Providers) EnableModelTools(ctx context.Context, providerID, modelID string) (provider.ModelSpec, error) {
	if err := p.ready(); err != nil {
		return provider.ModelSpec{}, err
	}
	providerID, modelID = strings.TrimSpace(providerID), strings.TrimSpace(modelID)
	if !isValidProviderID(providerID) || providerID == provider.FixtureProviderID || modelID == "" || len(modelID) > 512 {
		return provider.ModelSpec{}, apperr.New(apperr.CodeUnsupportedCapability, "provider.model_not_found")
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	repo := p.store.Providers()
	rec, err := repo.Get(ctx, providerID)
	if err != nil {
		return provider.ModelSpec{}, apperr.New(apperr.CodeProviderUnavailable, "provider.not_configured")
	}
	if _, err := validateProviderEndpoint(rec.Endpoint); err != nil {
		return provider.ModelSpec{}, err
	}
	adapter := provider.NewConfiguredAdapter(repo, p.creds, rec)
	spec, err := adapter.ResolveModel(ctx, modelID)
	if err != nil {
		return provider.ModelSpec{}, err
	}
	if err := provider.CheckToolCalls(ctx, adapter, spec); err != nil {
		return provider.ModelSpec{}, err
	}

	// Keep network I/O outside the transaction. Refuse to apply a result to
	// a different endpoint, credential or concurrently edited configuration.
	err = p.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		current, err := tx.Providers().Get(ctx, providerID)
		changed := apperr.New(apperr.CodeProviderUnavailable, "provider.tools_check_stale")
		if err != nil || current != rec {
			return changed
		}
		latest, err := provider.NewConfiguredAdapter(tx.Providers(), p.creds, current).ResolveModel(ctx, modelID)
		if err != nil {
			return err
		}
		if latest != spec {
			return changed
		}
		if spec.Capabilities.ToolCalls {
			return nil // Checking an enabled catalog model must not pin an override.
		}
		m, err := tx.Providers().ModelSettings(ctx, providerID, modelID)
		if errors.Is(err, sql.ErrNoRows) {
			m = storage.ModelSettings{ProviderID: providerID, ModelID: modelID,
				ContextWindow: spec.Capabilities.ContextWindow, MaxOutputTokens: spec.Capabilities.MaxOutputTokens}
		} else if err != nil {
			return err
		}
		m.ToolCalls = true
		return tx.Providers().SaveModelSettings(ctx, m)
	})
	if err != nil {
		return provider.ModelSpec{}, err
	}
	return p.ResolveModelCapabilities(providerID, modelID)
}
