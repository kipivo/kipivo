package sqlite

import (
	"context"
	"encoding/json"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

type providerRepo struct{ q querier }

func (r *providerRepo) Upsert(ctx context.Context, record storage.ProviderRecord) error {
	now := time.Now().UTC()
	if record.CreatedAt.IsZero() {
		record.CreatedAt = now
	}
	if record.UpdatedAt.IsZero() {
		record.UpdatedAt = now
	}
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO providers (id, display_name, endpoint, credential_ref, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			display_name = excluded.display_name,
			endpoint = excluded.endpoint,
			credential_ref = excluded.credential_ref,
			updated_at = excluded.updated_at
	`, record.ID, record.DisplayName, record.Endpoint, record.CredentialRef, formatTime(record.CreatedAt), formatTime(record.UpdatedAt))
	if err != nil {
		return wrapStorageErr("storage.provider_upsert_failed", err)
	}
	return nil
}

func (r *providerRepo) Get(ctx context.Context, id string) (storage.ProviderRecord, error) {
	var (
		p          storage.ProviderRecord
		createdRaw string
		updatedRaw string
	)
	err := r.q.QueryRowContext(ctx, `
		SELECT id, display_name, endpoint, credential_ref, created_at, updated_at
		FROM providers WHERE id = ?
	`, id).Scan(&p.ID, &p.DisplayName, &p.Endpoint, &p.CredentialRef, &createdRaw, &updatedRaw)
	if err != nil {
		return storage.ProviderRecord{}, err
	}
	if p.CreatedAt, err = parseTime(createdRaw); err != nil {
		return storage.ProviderRecord{}, err
	}
	if p.UpdatedAt, err = parseTime(updatedRaw); err != nil {
		return storage.ProviderRecord{}, err
	}
	return p, nil
}

func (r *providerRepo) List(ctx context.Context) ([]storage.ProviderRecord, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT id, display_name, endpoint, credential_ref, created_at, updated_at
		FROM providers
		ORDER BY created_at ASC, id ASC
	`)
	if err != nil {
		return nil, wrapStorageErr("storage.provider_list_failed", err)
	}
	defer rows.Close()

	var providers []storage.ProviderRecord
	for rows.Next() {
		var (
			p          storage.ProviderRecord
			createdRaw string
			updatedRaw string
		)
		if err := rows.Scan(&p.ID, &p.DisplayName, &p.Endpoint, &p.CredentialRef, &createdRaw, &updatedRaw); err != nil {
			return nil, err
		}
		if p.CreatedAt, err = parseTime(createdRaw); err != nil {
			return nil, err
		}
		if p.UpdatedAt, err = parseTime(updatedRaw); err != nil {
			return nil, err
		}
		providers = append(providers, p)
	}
	return providers, rows.Err()
}

// Bind discovery to the credential reference used for the HTTP request. A
// response for a previous endpoint cannot alter a replacement provider.
func (r *providerRepo) CacheToolModels(ctx context.Context, providerID, credentialRef string, models []string) error {
	raw, err := json.Marshal(models)
	if err != nil {
		return err
	}
	res, err := r.q.ExecContext(ctx, `UPDATE providers SET tool_models=? WHERE id=? AND credential_ref=?`, string(raw), providerID, credentialRef)
	if err != nil {
		return wrapStorageErr("storage.model_settings_failed", err)
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return apperr.New(apperr.CodeStaleSelection, "provider.metadata_unavailable")
	}
	return nil
}

func (r *providerRepo) AdvertisesTools(ctx context.Context, providerID, modelID string) (bool, error) {
	var enabled bool
	err := r.q.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM providers p,json_each(p.tool_models) m WHERE p.id=? AND m.value=?)`, providerID, modelID).Scan(&enabled)
	return enabled, err
}

func (r *providerRepo) ModelCatalog(ctx context.Context, providerID, modelID string) (storage.ModelCatalogEntry, error) {
	var m storage.ModelCatalogEntry
	var fetched string
	var tools, streaming, vision, reasoning, structured int
	err := r.q.QueryRowContext(ctx, `SELECT provider_id,model_id,display_name,context_window,max_output_tokens,tool_calls,streaming,vision,reasoning,structured_output,token_counter,source,fetched_at FROM model_catalog WHERE provider_id=? AND model_id=?`, providerID, modelID).Scan(
		&m.ProviderID, &m.ModelID, &m.DisplayName, &m.ContextWindow, &m.MaxOutputTokens, &tools, &streaming, &vision, &reasoning, &structured, &m.TokenCounter, &m.Source, &fetched,
	)
	if err != nil {
		return storage.ModelCatalogEntry{}, err
	}
	m.ToolCalls, m.Streaming, m.Vision, m.Reasoning, m.StructuredOutput = tools != 0, streaming != 0, vision != 0, reasoning != 0, structured != 0
	m.FetchedAt, err = parseTime(fetched)
	return m, err
}

func (r *providerRepo) ListModelCatalog(ctx context.Context, providerID string) ([]storage.ModelCatalogEntry, error) {
	rows, err := r.q.QueryContext(ctx, `SELECT provider_id,model_id,display_name,context_window,max_output_tokens,tool_calls,streaming,vision,reasoning,structured_output,token_counter,source,fetched_at FROM model_catalog WHERE provider_id=? ORDER BY display_name,model_id`, providerID)
	if err != nil {
		return nil, wrapStorageErr("storage.model_catalog_list_failed", err)
	}
	defer rows.Close()
	var out []storage.ModelCatalogEntry
	for rows.Next() {
		var m storage.ModelCatalogEntry
		var fetched string
		var tools, streaming, vision, reasoning, structured int
		if err := rows.Scan(&m.ProviderID, &m.ModelID, &m.DisplayName, &m.ContextWindow, &m.MaxOutputTokens, &tools, &streaming, &vision, &reasoning, &structured, &m.TokenCounter, &m.Source, &fetched); err != nil {
			return nil, wrapStorageErr("storage.model_catalog_scan_failed", err)
		}
		m.ToolCalls, m.Streaming, m.Vision, m.Reasoning, m.StructuredOutput = tools != 0, streaming != 0, vision != 0, reasoning != 0, structured != 0
		if m.FetchedAt, err = parseTime(fetched); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (r *providerRepo) ReplaceModelCatalog(ctx context.Context, providerID, credentialRef string, models []storage.ModelCatalogEntry) error {
	// The provider credential reference is part of the cache identity. A late
	// response from a replaced key cannot overwrite or clear the current catalog.
	var currentRef string
	if err := r.q.QueryRowContext(ctx, `SELECT credential_ref FROM providers WHERE id=?`, providerID).Scan(&currentRef); err != nil || currentRef != credentialRef {
		return apperr.New(apperr.CodeStaleSelection, "provider.metadata_unavailable")
	}
	if _, err := r.q.ExecContext(ctx, `DELETE FROM model_catalog WHERE provider_id=?`, providerID); err != nil {
		return wrapStorageErr("storage.model_catalog_failed", err)
	}
	for _, m := range models {
		if m.ProviderID != providerID || m.ModelID == "" || len(m.ModelID) > 512 || m.DisplayName == "" || len(m.DisplayName) > 512 || m.ContextWindow < 512 || m.ContextWindow > 100000000 || m.MaxOutputTokens < 0 || m.MaxOutputTokens >= m.ContextWindow || (m.Source != "remote" && m.Source != "preset" && m.Source != "manual") {
			return apperr.New(apperr.CodeStaleSelection, "provider.metadata_unavailable")
		}
		if m.FetchedAt.IsZero() {
			m.FetchedAt = time.Now().UTC()
		}
		if _, err := r.q.ExecContext(ctx, `INSERT INTO model_catalog(provider_id,model_id,display_name,context_window,max_output_tokens,tool_calls,streaming,vision,reasoning,structured_output,token_counter,source,fetched_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, m.ProviderID, m.ModelID, m.DisplayName, m.ContextWindow, m.MaxOutputTokens, m.ToolCalls, m.Streaming, m.Vision, m.Reasoning, m.StructuredOutput, m.TokenCounter, m.Source, formatTime(m.FetchedAt)); err != nil {
			return wrapStorageErr("storage.model_catalog_failed", err)
		}
	}
	toolModels := make([]string, 0, len(models))
	for _, m := range models {
		if m.ToolCalls {
			toolModels = append(toolModels, m.ModelID)
		}
	}
	raw, err := json.Marshal(toolModels)
	if err != nil {
		return err
	}
	res, err := r.q.ExecContext(ctx, `UPDATE providers SET tool_models=? WHERE id=? AND credential_ref=?`, string(raw), providerID, credentialRef)
	if err != nil {
		return wrapStorageErr("storage.model_catalog_failed", err)
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return apperr.New(apperr.CodeStaleSelection, "provider.metadata_unavailable")
	}
	return nil
}

func (r *providerRepo) ModelSettings(ctx context.Context, providerID, modelID string) (storage.ModelSettings, error) {
	m := storage.ModelSettings{ProviderID: providerID, ModelID: modelID}
	err := r.q.QueryRowContext(ctx, `SELECT context_window,max_output_tokens,tool_calls,token_counter FROM model_settings WHERE provider_id=? AND model_id=?`, providerID, modelID).Scan(&m.ContextWindow, &m.MaxOutputTokens, &m.ToolCalls, &m.TokenCounter)
	return m, err
}

func (r *providerRepo) SaveModelSettings(ctx context.Context, m storage.ModelSettings) error {
	_, err := r.q.ExecContext(ctx, `INSERT INTO model_settings (provider_id,model_id,context_window,max_output_tokens,tool_calls,token_counter) VALUES (?,?,?,?,?,?)
 ON CONFLICT(provider_id,model_id) DO UPDATE SET context_window=excluded.context_window,max_output_tokens=excluded.max_output_tokens,tool_calls=excluded.tool_calls,token_counter=excluded.token_counter`, m.ProviderID, m.ModelID, m.ContextWindow, m.MaxOutputTokens, m.ToolCalls, m.TokenCounter)
	if err != nil {
		return wrapStorageErr("storage.model_settings_failed", err)
	}
	return nil
}

func (r *providerRepo) Delete(ctx context.Context, id string) error {
	_, err := r.q.ExecContext(ctx, `DELETE FROM providers WHERE id = ?`, id)
	if err != nil {
		return wrapStorageErr("storage.provider_delete_failed", err)
	}
	return nil
}
