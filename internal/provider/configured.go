package provider

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

// NewConfiguredAdapter applies the same saved capabilities on profile open
// and on a live provider update. Credentials are resolved only at dispatch.
func NewConfiguredAdapter(models storage.ProviderRepository, creds CredentialStore, rec storage.ProviderRecord) Adapter {
	return &configuredProvider{models: models, OpenAIAdapter: NewOpenAIAdapter(OpenAIConfig{
		ID: rec.ID, Endpoint: rec.Endpoint, CredentialRef: rec.CredentialRef, Credentials: creds,
	})}
}

// Resolve settings for interactive and scheduled runs through the same adapter.
// Each accepted run retains its own copy even if settings change later.
type configuredProvider struct {
	*OpenAIAdapter
	models storage.ProviderRepository
}

func (p *configuredProvider) ResolveModel(ctx context.Context, id string) (ModelSpec, error) {
	spec, err := p.OpenAIAdapter.ResolveModel(ctx, id)
	if err != nil {
		return spec, err
	}
	m, err := p.models.ModelSettings(ctx, p.ID(), spec.ModelID)
	if errors.Is(err, sql.ErrNoRows) {
		enabled, err := p.models.AdvertisesTools(ctx, p.ID(), spec.ModelID)
		if err != nil {
			return ModelSpec{}, apperr.New(apperr.CodeStorageUnavailable, "provider.settings_unavailable")
		}
		if enabled {
			spec.Capabilities.ToolCalls = true
			spec.CapabilityRevision = "catalog-tools"
		}
		return spec, nil
	}
	if err != nil {
		return ModelSpec{}, apperr.New(apperr.CodeStorageUnavailable, "provider.settings_unavailable")
	}
	if m.TokenCounter != "" {
		spec.TokenCounter = m.TokenCounter
		spec.CounterOverride = true
	}
	spec.Capabilities.ContextWindow = m.ContextWindow
	spec.Capabilities.MaxOutputTokens = m.MaxOutputTokens
	spec.Capabilities.ToolCalls = m.ToolCalls
	spec.CapabilityRevision = fmt.Sprintf("configured:%d:%d:%t:%s", m.ContextWindow, m.MaxOutputTokens, m.ToolCalls, spec.TokenCounter)
	return spec, nil
}
