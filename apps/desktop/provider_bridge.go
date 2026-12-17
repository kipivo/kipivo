package main

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// ProviderView is the redacted provider summary returned across the MyGo bridge.
type ProviderView struct {
	ID                    string `json:"id"`
	DisplayName           string `json:"displayName"`
	Endpoint              string `json:"endpoint"`
	HasCredential         bool   `json:"hasCredential"`
	CredentialUnavailable bool   `json:"credentialUnavailable,omitempty"`
	BuiltIn               bool   `json:"builtIn"`
}

// SaveProviderInput configures or updates an OpenAI-compatible provider without
// ever persisting raw API keys in SQLite.
type SaveProviderInput struct {
	ID          string `json:"id,omitempty"`
	DisplayName string `json:"displayName"`
	Endpoint    string `json:"endpoint"`
	APIKey      string `json:"apiKey,omitempty"`
}

// Providers exposes provider configuration and credential management over MyGo.
type Providers struct {
	// Serialize metadata changes with credential rotation and adapter publication.
	writeMu sync.Mutex
	search  *webSearch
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
		p.runs.RegisterAdapter(provider.NewConfiguredAdapter(p.store.Providers(), p.creds, rec))
	}
	return nil
}

// An unreadable key must not be presented as missing or ready for replacement.
func (p *Providers) providerView(ctx context.Context, rec storage.ProviderRecord) ProviderView {
	has, err := p.creds.Has(ctx, rec.CredentialRef)
	return ProviderView{
		ID: rec.ID, DisplayName: rec.DisplayName, Endpoint: rec.Endpoint,
		HasCredential: err == nil && has, CredentialUnavailable: err != nil,
	}
}

// ListProviders returns the built-in offline fixture plus all configured providers.
func (p *Providers) ListProviders() ([]ProviderView, error) {
	if err := p.ready(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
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
		views = append(views, p.providerView(ctx, rec))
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

// SaveProvider stores the API key in the configured credential store.
// The chat profile holds only the provider settings and credential reference.
func (p *Providers) SaveProvider(in SaveProviderInput) (view ProviderView, err error) {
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

	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	ctx := context.Background()
	previous, err := p.store.Providers().Get(ctx, id)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return ProviderView{}, apperr.New(apperr.CodeStorageUnavailable, "provider.settings_unavailable")
	}
	exists := err == nil
	changed := exists && previous.Endpoint != endpoint
	key := strings.TrimSpace(in.APIKey)
	if changed && key == "" {
		return ProviderView{}, apperr.New(apperr.CodeInvalidCredentials, "provider.endpoint_key_required")
	}

	rotation := provider.NewCredentialRotation(p.creds)
	defer func() {
		if rotation.Rollback(ctx) != nil {
			err = errors.Join(err, apperr.New(apperr.CodeStorageUnavailable, "provider.key_cleanup_failed"))
		}
	}()

	// Changing a key at the same destination also needs a fresh reference.
	// Otherwise a failed metadata write silently changes the live adapter.
	credRef := previous.CredentialRef
	if key != "" {
		if exists {
			if _, err := p.creds.Has(ctx, credRef); err != nil {
				return ProviderView{}, err
			}
		}
		credRef, err = rotation.Replace(ctx, "provider", credRef, key)
		if err != nil {
			return ProviderView{}, err
		}
	} else if !exists {
		credRef = "provider/" + uuid.NewString()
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
		return ProviderView{}, err
	}
	p.runs.RegisterAdapter(provider.NewConfiguredAdapter(p.store.Providers(), p.creds, rec))
	if err := rotation.Commit(ctx); err != nil {
		return ProviderView{}, apperr.New(apperr.CodeStorageUnavailable, "provider.old_key_cleanup_failed")
	}
	return p.providerView(ctx, rec), nil
}

// DeleteProvider removes the provider's credential from the configured store and deletes
// its metadata while leaving historical conversations intact and readable.
func (p *Providers) DeleteProvider(id string) error {
	if err := p.ready(); err != nil {
		return err
	}
	id = strings.TrimSpace(id)
	if id == "" || id == provider.FixtureProviderID {
		return apperr.New(apperr.CodeProviderUnavailable, "provider.reserved_id")
	}
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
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
