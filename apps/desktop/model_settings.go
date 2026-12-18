package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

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

// ModelCatalogView is a normalized, redacted model directory entry cached in SQLite.
type ModelCatalogView struct {
	ModelID          string    `json:"modelId"`
	DisplayName      string    `json:"displayName"`
	ContextWindow    int       `json:"contextWindow"`
	MaxOutputTokens  int       `json:"maxOutputTokens"`
	ToolCalls        bool      `json:"toolCalls"`
	Streaming        bool      `json:"streaming"`
	Vision           bool      `json:"vision"`
	Reasoning        bool      `json:"reasoning"`
	StructuredOutput bool      `json:"structuredOutput"`
	TokenCounter     string    `json:"tokenCounter,omitempty"`
	Source           string    `json:"source"`
	FetchedAt        time.Time `json:"fetchedAt"`
}

// ListModelCatalog reads the local model snapshot without contacting a provider.
func (p *Providers) ListModelCatalog(ctx context.Context, providerID string) ([]ModelCatalogView, error) {
	if err := p.ready(); err != nil {
		return nil, err
	}
	entries, err := p.store.Providers().ListModelCatalog(ctx, strings.TrimSpace(providerID))
	if err != nil {
		return nil, err
	}
	out := make([]ModelCatalogView, 0, len(entries))
	for _, m := range entries {
		out = append(out, ModelCatalogView{ModelID: m.ModelID, DisplayName: m.DisplayName, ContextWindow: m.ContextWindow, MaxOutputTokens: m.MaxOutputTokens, ToolCalls: m.ToolCalls, Streaming: m.Streaming, Vision: m.Vision, Reasoning: m.Reasoning, StructuredOutput: m.StructuredOutput, TokenCounter: m.TokenCounter, Source: m.Source, FetchedAt: m.FetchedAt})
	}
	return out, nil
}

func advertisedTools(explicit *bool, parameters []string) *bool {
	if explicit != nil || parameters == nil {
		return explicit
	}
	v := slices.Contains(parameters, "tools")
	return &v
}

type catalogModel struct {
	ID            string   `json:"id"`
	DisplayName   string   `json:"name"`
	OwnedBy       string   `json:"owned_by"`
	Window        *int     `json:"context_length"`
	ContextWindow *int     `json:"context_window"`
	Output        *int     `json:"max_output_tokens"`
	Parameters    []string `json:"supported_parameters"`
	Capabilities  struct {
		Tools            *bool `json:"tool_calls"`
		Streaming        *bool `json:"streaming"`
		Vision           *bool `json:"vision"`
		Reasoning        *bool `json:"reasoning"`
		StructuredOutput *bool `json:"structured_output"`
	} `json:"capabilities"`
}

type modelCatalog struct {
	credentialRef string
	Data          []catalogModel `json:"data"`
}

func catalogEntry(providerID string, row catalogModel, fetched time.Time) storage.ModelCatalogEntry {
	id := strings.TrimSpace(row.ID)
	preset, hasPreset := provider.ModelPresetFor(id)
	entry := storage.ModelCatalogEntry{
		ProviderID: providerID, ModelID: id, DisplayName: id,
		ContextWindow: 32768, Source: "remote", FetchedAt: fetched,
		Streaming: true, TokenCounter: providerCounter(id),
	}
	if hasPreset {
		entry.DisplayName, entry.ContextWindow, entry.MaxOutputTokens = preset.DisplayName, preset.ContextWindow, preset.MaxOutputTokens
		entry.Streaming, entry.Vision, entry.Reasoning, entry.StructuredOutput = preset.Streaming, preset.Vision, preset.Reasoning, preset.StructuredOutput
		entry.TokenCounter = preset.TokenCounter
	}
	if row.DisplayName != "" {
		entry.DisplayName = strings.TrimSpace(row.DisplayName)
	}
	if row.OwnedBy != "" && entry.DisplayName == id {
		entry.DisplayName = row.OwnedBy + " / " + id
	}
	if row.Window != nil {
		entry.ContextWindow = *row.Window
	}
	if row.ContextWindow != nil {
		entry.ContextWindow = *row.ContextWindow
	}
	if row.Output != nil {
		entry.MaxOutputTokens = max(0, *row.Output)
	}
	if tools := advertisedTools(row.Capabilities.Tools, row.Parameters); tools != nil {
		entry.ToolCalls = *tools
	}
	if row.Capabilities.Streaming != nil {
		entry.Streaming = *row.Capabilities.Streaming
	}
	if row.Capabilities.Vision != nil {
		entry.Vision = *row.Capabilities.Vision
	}
	if row.Capabilities.Reasoning != nil {
		entry.Reasoning = *row.Capabilities.Reasoning
	}
	if row.Capabilities.StructuredOutput != nil {
		entry.StructuredOutput = *row.Capabilities.StructuredOutput
	}
	if entry.DisplayName == "" || len(entry.DisplayName) > 512 {
		entry.DisplayName = id
	}
	if entry.ContextWindow < 512 || entry.ContextWindow > 100000000 {
		entry.ContextWindow = 32768
	}
	if entry.MaxOutputTokens >= entry.ContextWindow {
		entry.MaxOutputTokens = 0
	}
	return entry
}

func providerCounter(id string) string {
	if preset, ok := provider.ModelPresetFor(id); ok && preset.TokenCounter != "" {
		return preset.TokenCounter
	}
	return ""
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
	fetched := time.Now().UTC()
	ids := make([]string, 0, len(catalog.Data))
	entries := make([]storage.ModelCatalogEntry, 0, min(500, len(catalog.Data)))
	seen := map[string]bool{}
	for _, row := range catalog.Data {
		id := strings.TrimSpace(row.ID)
		if id == "" || len(id) > 512 || seen[id] {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
		entries = append(entries, catalogEntry(providerID, row, fetched))
		if len(ids) >= 500 {
			break
		}
	}
	if err := p.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		return tx.Providers().ReplaceModelCatalog(ctx, providerID, catalog.credentialRef, entries)
	}); err != nil {
		return nil, err
	}
	slices.Sort(ids)
	return ids, nil
}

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
