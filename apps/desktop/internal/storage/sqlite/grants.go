package sqlite

import (
	"context"
	"database/sql"
	"time"

	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

// GrantStore returns a SQLite-backed permissions.GrantStore sharing this Store's writer connection.
func (s *Store) GrantStore() permissions.GrantStore {
	return &grantRepo{q: s.db}
}

type grantRepo struct{ q querier }

var _ permissions.GrantStore = (*grantRepo)(nil)

func (r *grantRepo) ListActive(ctx context.Context, botID string, trigger storage.RunTrigger, capability tools.Capability) ([]permissions.Grant, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT id, bot_id, trigger, capability, scope, scope_id, argument_digest,
		       policy_version, consumed_at, expires_at, revoked_at, created_at
		FROM grants
		WHERE bot_id = ? AND trigger = ? AND capability = ? AND revoked_at IS NULL
		ORDER BY created_at ASC, id ASC
	`, botID, string(trigger), string(capability))
	if err != nil {
		return nil, wrapStorageErr("storage.grant_list_failed", err)
	}
	defer rows.Close()

	var out []permissions.Grant
	for rows.Next() {
		var (
			g           permissions.Grant
			trig        string
			capStr      string
			scopeStr    string
			consumedRaw sql.NullString
			expiresRaw  sql.NullString
			revokedRaw  sql.NullString
			createdRaw  string
		)
		if err := rows.Scan(
			&g.ID, &g.BotID, &trig, &capStr, &scopeStr, &g.ScopeID, &g.ArgumentDigest,
			&g.PolicyVersion, &consumedRaw, &expiresRaw, &revokedRaw, &createdRaw,
		); err != nil {
			return nil, err
		}
		g.Trigger = storage.RunTrigger(trig)
		g.Capability = tools.Capability(capStr)
		g.Scope = permissions.Scope(scopeStr)
		if g.ConsumedAt, err = parseNullTime(consumedRaw); err != nil {
			return nil, err
		}
		if g.ExpiresAt, err = parseNullTime(expiresRaw); err != nil {
			return nil, err
		}
		if g.RevokedAt, err = parseNullTime(revokedRaw); err != nil {
			return nil, err
		}
		if g.CreatedAt, err = parseTime(createdRaw); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func (r *grantRepo) Create(ctx context.Context, g permissions.Grant) error {
	if g.CreatedAt.IsZero() {
		g.CreatedAt = time.Now().UTC()
	}
	if g.PolicyVersion <= 0 {
		g.PolicyVersion = permissions.CurrentPolicyVersion
	}
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO grants (
			id, bot_id, trigger, capability, scope, scope_id, argument_digest,
			policy_version, consumed_at, expires_at, revoked_at, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, g.ID, g.BotID, string(g.Trigger), string(g.Capability), string(g.Scope), g.ScopeID,
		g.ArgumentDigest, g.PolicyVersion, formatNullTime(g.ConsumedAt), formatNullTime(g.ExpiresAt),
		formatNullTime(g.RevokedAt), formatTime(g.CreatedAt))
	if err != nil {
		return wrapStorageErr("storage.grant_create_failed", err)
	}
	return nil
}

func (r *grantRepo) ConsumeCallGrant(ctx context.Context, grantID string, now time.Time) (bool, error) {
	res, err := r.q.ExecContext(ctx, `
		UPDATE grants
		SET consumed_at = ?
		WHERE id = ? AND scope = 'call' AND consumed_at IS NULL AND revoked_at IS NULL
	`, formatTime(now), grantID)
	if err != nil {
		return false, wrapStorageErr("storage.grant_consume_failed", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return affected > 0, nil
}

func (r *grantRepo) RevokeBotCapability(ctx context.Context, botID string, trigger storage.RunTrigger, capability tools.Capability, now time.Time) error {
	_, err := r.q.ExecContext(ctx, `
		UPDATE grants
		SET revoked_at = ?
		WHERE scope = 'bot' AND bot_id = ? AND trigger = ? AND capability = ? AND revoked_at IS NULL
	`, formatTime(now), botID, string(trigger), string(capability))
	if err != nil {
		return wrapStorageErr("storage.grant_revoke_failed", err)
	}
	return nil
}
