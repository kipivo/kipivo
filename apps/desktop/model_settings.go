package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// Resolve settings for interactive and scheduled runs through the same adapter.
// Each accepted run retains its own copy even if settings change later.
type configuredProvider struct {
	*provider.OpenAIAdapter
	models storage.ProviderRepository
}

func (p *configuredProvider) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := p.OpenAIAdapter.ResolveModel(ctx, id)
	if err != nil {
		return spec, err
	}
	m, err := p.models.ModelSettings(ctx, p.ID(), spec.ModelID)
	if errors.Is(err, sql.ErrNoRows) {
		enabled, err := p.models.AdvertisesTools(ctx, p.ID(), spec.ModelID)
		if err != nil {
			return provider.ModelSpec{}, apperr.New(apperr.CodeStorageUnavailable, "provider.settings_unavailable")
		}
		if enabled {
			spec.Capabilities.ToolCalls = true
			spec.CapabilityRevision = "catalog-tools"
		}
		return spec, nil
	}
	if err != nil {
		return provider.ModelSpec{}, apperr.New(apperr.CodeStorageUnavailable, "provider.settings_unavailable")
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

// SaveModelSettings stores the explicit capabilities of one configured model.
func (p *Providers) SaveModelSettings(m storage.ModelSettings) (provider.ModelSpec, error) {
	if err := p.ready(); err != nil {
		return provider.ModelSpec{}, err
	}
	m.ProviderID = strings.TrimSpace(m.ProviderID)
	m.ModelID = strings.TrimSpace(m.ModelID)
	if !slices.Contains([]string{"", "cl100k_base", "o200k_base", "estimate"}, m.TokenCounter) || m.ProviderID == "" || m.ProviderID == provider.FixtureProviderID || m.ModelID == "" || len(m.ModelID) > 512 || m.ContextWindow < 512 || m.ContextWindow > 100000000 || m.MaxOutputTokens < 0 || m.MaxOutputTokens >= m.ContextWindow-256 {
		return provider.ModelSpec{}, apperr.New(apperr.CodeUnsupportedCapability, "provider.invalid_limits")
	}
	if err := p.store.Providers().SaveModelSettings(context.Background(), m); err != nil {
		return provider.ModelSpec{}, err
	}
	return p.ResolveModelCapabilities(m.ProviderID, m.ModelID)
}

// ModelHints contains only fields explicitly advertised by the selected endpoint.
type ModelHints struct {
	ContextWindow   *int  `json:"contextWindow,omitempty"`
	MaxOutputTokens *int  `json:"maxOutputTokens,omitempty"`
	ToolCalls       *bool `json:"toolCalls,omitempty"`
}

func advertisedTools(explicit *bool, parameters []string) *bool {
	if explicit != nil || parameters == nil {
		return explicit
	}
	v := slices.Contains(parameters, "tools")
	return &v
}

type modelCatalog struct {
	credentialRef string
	Data          []struct {
		ID            string   `json:"id"`
		Window        *int     `json:"context_length"`
		ContextWindow *int     `json:"context_window"`
		Output        *int     `json:"max_output_tokens"`
		Parameters    []string `json:"supported_parameters"`
		Capabilities  struct {
			Tools *bool `json:"tool_calls"`
		} `json:"capabilities"`
	} `json:"data"`
}

func (p *Providers) catalog(ctx context.Context, providerID string) (modelCatalog, error) {
	var catalog modelCatalog
	if err := p.ready(); err != nil {
		return catalog, err
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	rec, err := p.store.Providers().Get(ctx, providerID)
	if err != nil {
		return catalog, apperr.New(apperr.CodeProviderUnavailable, "provider.not_configured")
	}
	endpoint, err := validateProviderEndpoint(rec.Endpoint)
	if err != nil {
		return catalog, err
	}
	key, failure := provider.ReadAPIKey(ctx, p.creds, rec.CredentialRef)
	if failure != nil {
		return catalog, failure
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint+"/models", nil)
	if err != nil {
		return catalog, apperr.New(apperr.CodeProviderUnavailable, "provider.invalid_endpoint")
	}
	req.Header.Set("Authorization", "Bearer "+key)
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	unavailable := apperr.New(apperr.CodeProviderUnavailable, "provider.metadata_unavailable")
	if err != nil {
		return catalog, unavailable
	}
	defer resp.Body.Close()
	if resp.StatusCode == 401 || resp.StatusCode == 403 {
		return catalog, apperr.New(apperr.CodeInvalidCredentials, "provider.authentication_failed")
	}
	if resp.StatusCode == 404 || resp.StatusCode == 405 {
		return catalog, apperr.New(apperr.CodeUnsupportedCapability, "provider.discovery_unsupported")
	}
	if resp.StatusCode != http.StatusOK {
		return catalog, unavailable
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&catalog) != nil {
		return catalog, unavailable
	}

	catalog.credentialRef = rec.CredentialRef
	return catalog, nil
}

// ListModels is an explicit authenticated connectivity check. It never generates text.
func (p *Providers) ListModels(ctx context.Context, providerID string) ([]string, error) {
	catalog, err := p.catalog(ctx, providerID)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0)
	toolModels := make([]string, 0)
	seen := map[string]bool{}
	for _, row := range catalog.Data {
		id := strings.TrimSpace(row.ID)
		if id != "" && len(id) <= 512 && !seen[id] {
			ids = append(ids, id)
			if tools := advertisedTools(row.Capabilities.Tools, row.Parameters); tools != nil && *tools {
				toolModels = append(toolModels, id)
			}
			seen[id] = true
		}
		if len(ids) >= 500 {
			break
		}
	}
	if err := p.store.Providers().CacheToolModels(ctx, providerID, catalog.credentialRef, toolModels); err != nil {
		return nil, err
	}
	slices.Sort(ids)
	return ids, nil
}

// InspectModel reads optional metadata on demand. The user reviews it before saving.
func (p *Providers) InspectModel(ctx context.Context, providerID, modelID string) (ModelHints, error) {
	catalog, err := p.catalog(ctx, providerID)
	if err != nil {
		return ModelHints{}, err
	}
	unavailable := apperr.New(apperr.CodeProviderUnavailable, "provider.metadata_unavailable")
	for _, m := range catalog.Data {
		if m.ID != strings.TrimSpace(modelID) {
			continue
		}
		if m.Window == nil {
			m.Window = m.ContextWindow
		}
		tools := advertisedTools(m.Capabilities.Tools, m.Parameters)
		return ModelHints{ContextWindow: m.Window, MaxOutputTokens: m.Output, ToolCalls: tools}, nil
	}
	return ModelHints{}, unavailable
}
