package main

import (
	"context"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"kipivo.local/desktop/internal/agent"
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage"
)

// ProviderView is the redacted provider summary returned across the MyGo bridge.
type ProviderView struct {
	ID            string `json:"id"`
	DisplayName   string `json:"displayName"`
	Endpoint      string `json:"endpoint"`
	HasCredential bool   `json:"hasCredential"`
	BuiltIn       bool   `json:"builtIn"`
}

// SaveProviderInput configures or updates an OpenAI-compatible provider without
// ever persisting raw API keys in SQLite.
type SaveProviderInput struct {
	ID          string `json:"id,omitempty"`
	DisplayName string `json:"displayName"`
	Endpoint    string `json:"endpoint"`
	APIKey      string `json:"apiKey,omitempty"`
}

// Providers exposes provider configuration and OS credential management over MyGo.
type Providers struct {
	store   storage.Store
	creds   provider.CredentialStore
	runs    *agent.Manager
	initErr error
}

func (p *Providers) ready() error {
	if p == nil || p.store == nil || p.creds == nil || p.runs == nil {
		if p != nil && p.initErr != nil {
			return p.initErr
		}
		return apperr.New(apperr.CodeStorageUnavailable, "storage.not_initialized")
	}
	return nil
}

func validateProviderEndpoint(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", apperr.New(apperr.CodeProviderUnavailable, "provider.invalid_endpoint")
	}
	host := u.Hostname()
	isLoopback := host == "127.0.0.1" || host == "localhost" || host == "::1"
	if u.Scheme != "https" && !(u.Scheme == "http" && isLoopback) {
		return "", apperr.New(apperr.CodeProviderUnavailable, "provider.insecure_endpoint")
	}
	return strings.TrimRight(trimmed, "/"), nil
}

func (p *Providers) registerRecord(rec storage.ProviderRecord) {
	p.runs.RegisterAdapter(&configuredProvider{models: p.store.Providers(), OpenAIAdapter: provider.NewOpenAIAdapter(provider.OpenAIConfig{
		ID:            rec.ID,
		Endpoint:      rec.Endpoint,
		CredentialRef: rec.CredentialRef,
		Credentials:   p.creds,
	})})
}

// loadSaved registers all persisted providers into the run manager on startup.
func (p *Providers) loadSaved(ctx context.Context) error {
	if err := p.ready(); err != nil {
		return err
	}
	records, err := p.store.Providers().List(ctx)
	if err != nil {
		return err
	}
	for _, rec := range records {
		p.registerRecord(rec)
	}
	return nil
}

// ListProviders returns the built-in offline fixture plus all configured providers.
func (p *Providers) ListProviders() ([]ProviderView, error) {
	if err := p.ready(); err != nil {
		return nil, err
	}
	ctx := context.Background()
	records, err := p.store.Providers().List(ctx)
	if err != nil {
		return nil, err
	}
	views := make([]ProviderView, 0, len(records)+1)
	views = append(views, ProviderView{
		ID:            provider.FixtureProviderID,
		DisplayName:   "Local Fixture（离线演示）",
		Endpoint:      "local://fixture",
		HasCredential: true,
		BuiltIn:       true,
	})
	for _, rec := range records {
		hasCred, _ := p.creds.Has(ctx, rec.CredentialRef)
		views = append(views, ProviderView{
			ID:            rec.ID,
			DisplayName:   rec.DisplayName,
			Endpoint:      rec.Endpoint,
			HasCredential: hasCred,
		})
	}
	return views, nil
}

func isValidProviderID(id string) bool {
	if len(id) == 0 || len(id) > 64 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		isAlpha := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
		isDigit := c >= '0' && c <= '9'
		if !isAlpha && !isDigit && c != '_' && c != '-' {
			return false
		}
	}
	return true
}

// SaveProvider validates and saves an OpenAI-compatible provider, storing its
// API key in the OS credential store rather than SQLite.
func (p *Providers) SaveProvider(in SaveProviderInput) (ProviderView, error) {
	if err := p.ready(); err != nil {
		return ProviderView{}, err
	}
	name := strings.TrimSpace(in.DisplayName)
	if name == "" {
		return ProviderView{}, apperr.New(apperr.CodeProviderUnavailable, "provider.missing_name")
	}
	endpoint, err := validateProviderEndpoint(in.Endpoint)
	if err != nil {
		return ProviderView{}, err
	}

	id := strings.TrimSpace(in.ID)
	if id == provider.FixtureProviderID {
		return ProviderView{}, apperr.New(apperr.CodeProviderUnavailable, "provider.reserved_id")
	}
	if id == "" {
		id = "prov_" + uuid.NewString()
	} else if !isValidProviderID(id) {
		return ProviderView{}, apperr.New(apperr.CodeProviderUnavailable, "provider.invalid_id")
	}

	ctx := context.Background()
	credRef := "provider/" + id
	hadCred, _ := p.creds.Has(ctx, credRef)
	wroteNewCred := false
	if key := strings.TrimSpace(in.APIKey); key != "" {
		if err := p.creds.Put(ctx, credRef, key); err != nil {
			return ProviderView{}, err
		}
		wroteNewCred = !hadCred
	}

	now := time.Now().UTC()
	rec := storage.ProviderRecord{
		ID:            id,
		DisplayName:   name,
		Endpoint:      endpoint,
		CredentialRef: credRef,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	if err := p.store.Providers().Upsert(ctx, rec); err != nil {
		if wroteNewCred {
			_ = p.creds.Delete(ctx, credRef)
		}
		return ProviderView{}, err
	}
	p.registerRecord(rec)

	hasCred, _ := p.creds.Has(ctx, credRef)
	return ProviderView{
		ID:            rec.ID,
		DisplayName:   rec.DisplayName,
		Endpoint:      rec.Endpoint,
		HasCredential: hasCred,
	}, nil
}

// DeleteProvider removes the provider's credential from the OS store and deletes
// its metadata while leaving historical conversations intact and readable.
func (p *Providers) DeleteProvider(id string) error {
	if err := p.ready(); err != nil {
		return err
	}
	id = strings.TrimSpace(id)
	if id == "" || id == provider.FixtureProviderID {
		return apperr.New(apperr.CodeProviderUnavailable, "provider.reserved_id")
	}
	ctx := context.Background()
	rec, err := p.store.Providers().Get(ctx, id)
	if err != nil {
		return err
	}
	if err := p.creds.Delete(ctx, rec.CredentialRef); err != nil {
		return err
	}
	if err := p.store.Providers().Delete(ctx, id); err != nil {
		return err
	}
	p.runs.UnregisterAdapter(id)
	return nil
}

// ResolveModelCapabilities resolves the effective capability snapshot for providerID and modelID
// so the UI can surface unsupported tools before sending.
func (p *Providers) ResolveModelCapabilities(providerID string, modelID string) (provider.ModelSpec, error) {
	if err := p.ready(); err != nil {
		return provider.ModelSpec{}, err
	}
	return p.runs.ResolveModelCapabilities(context.Background(), providerID, modelID)
}
