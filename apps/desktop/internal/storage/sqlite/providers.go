package sqlite

import (
	"context"
	"time"

	"kipivo.local/desktop/internal/storage"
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

func (r *providerRepo) ModelSettings(ctx context.Context, providerID, modelID string) (storage.ModelSettings, error) {
	m := storage.ModelSettings{ProviderID: providerID, ModelID: modelID}
	err := r.q.QueryRowContext(ctx, `SELECT context_window,max_output_tokens,tool_calls FROM model_settings WHERE provider_id=? AND model_id=?`, providerID, modelID).Scan(&m.ContextWindow, &m.MaxOutputTokens, &m.ToolCalls)
	return m, err
}

func (r *providerRepo) SaveModelSettings(ctx context.Context, m storage.ModelSettings) error {
	_, err := r.q.ExecContext(ctx, `INSERT INTO model_settings (provider_id,model_id,context_window,max_output_tokens,tool_calls) VALUES (?,?,?,?,?)
 ON CONFLICT(provider_id,model_id) DO UPDATE SET context_window=excluded.context_window,max_output_tokens=excluded.max_output_tokens,tool_calls=excluded.tool_calls`, m.ProviderID, m.ModelID, m.ContextWindow, m.MaxOutputTokens, m.ToolCalls)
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
