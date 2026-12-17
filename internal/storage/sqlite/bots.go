package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

type botRepo struct{ q querier }

func (r *botRepo) ensureDefaultRow(ctx context.Context) error {
	now := time.Now().UTC()
	_, err := r.q.ExecContext(ctx, `
		INSERT OR IGNORE INTO bots (id, revision, name, instructions, default_model_ref, is_default, created_at, updated_at)
		VALUES (?, 1, ?, '', '', 1, ?, ?)
	`, DefaultBotID, DefaultBotName, formatTime(now), formatTime(now))
	if err != nil {
		return wrapStorageErr("storage.bot_init_failed", err)
	}
	return nil
}

func (r *botRepo) EnsureDefault(ctx context.Context) (storage.Bot, error) {
	if err := r.ensureDefaultRow(ctx); err != nil {
		return storage.Bot{}, err
	}
	return r.Get(ctx, DefaultBotID)
}

const botColumns = "id, revision, name, instructions, default_model_ref, is_default, created_at, updated_at, specialty"

func scanBot(scan func(...any) error) (storage.Bot, error) {
	var b storage.Bot
	var created, updated string
	if err := scan(&b.ID, &b.Revision, &b.Name, &b.Instructions, &b.DefaultModelRef, &b.IsDefault, &created, &updated, &b.Specialty); err != nil {
		return storage.Bot{}, err
	}
	var err error
	if b.CreatedAt, err = parseTime(created); err != nil {
		return storage.Bot{}, err
	}
	if b.UpdatedAt, err = parseTime(updated); err != nil {
		return storage.Bot{}, err
	}
	return b, nil
}

func (r *botRepo) Get(ctx context.Context, id string) (storage.Bot, error) {
	return scanBot(r.q.QueryRowContext(ctx, "SELECT "+botColumns+" FROM bots WHERE id=?", id).Scan)
}

func (r *botRepo) List(ctx context.Context) ([]storage.Bot, error) {
	rows, err := r.q.QueryContext(ctx, "SELECT "+botColumns+" FROM bots ORDER BY is_default DESC, created_at, id")
	if err != nil {
		return nil, wrapStorageErr("storage.bot_list_failed", err)
	}
	defer rows.Close()
	var out []storage.Bot
	for rows.Next() {
		b, err := scanBot(rows.Scan)
		if err != nil {
			return nil, wrapStorageErr("storage.bot_scan_failed", err)
		}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		return nil, wrapStorageErr("storage.bot_list_failed", err)
	}
	return out, nil
}

// ListViews reads one Bot or the entire directory with its settings. The peer
// subquery avoids multiplying partner rows by the number of active grants.
func (r *botRepo) ListViews(ctx context.Context, botID string) ([]storage.BotView, error) {
	query := `SELECT b.id,b.revision,b.name,b.instructions,b.default_model_ref,b.is_default,
 b.created_at,b.updated_at,b.specialty,
 count(*) FILTER (WHERE g.trigger=? AND g.capability=?)>0,
 count(*) FILTER (WHERE g.trigger=? AND g.capability=?)>0,
 count(*) FILTER (WHERE g.trigger=? AND g.capability=?)>0,
 count(*) FILTER (WHERE g.trigger=? AND g.capability=?)>0,
 (SELECT json_group_array(peer.id ORDER BY peer.name,peer.id)
  FROM bot_partners p JOIN bots peer ON peer.id=CASE WHEN p.first_id=b.id THEN p.second_id ELSE p.first_id END
  WHERE p.first_id=b.id OR p.second_id=b.id)
 FROM bots b LEFT JOIN grants g ON g.bot_id=b.id AND g.scope=? AND g.scope_id=b.id
  AND g.policy_version=? AND g.revoked_at IS NULL
  AND (g.expires_at IS NULL OR julianday(g.expires_at)>julianday('now'))`
	args := []any{
		storage.TriggerInteractive, tools.CapWebSearch, storage.TriggerInteractive, tools.CapFetchContent,
		storage.TriggerScheduled, tools.CapWebSearch, storage.TriggerScheduled, tools.CapFetchContent,
		permissions.ScopeBot, permissions.CurrentPolicyVersion,
	}
	if botID != "" {
		query += " WHERE b.id=?"
		args = append(args, botID)
	}
	rows, err := r.q.QueryContext(ctx, query+" GROUP BY b.id ORDER BY b.is_default DESC,b.created_at,b.id", args...)
	if err != nil {
		return nil, wrapStorageErr("storage.bot_list_failed", err)
	}
	defer rows.Close()
	views := []storage.BotView{}
	for rows.Next() {
		var v storage.BotView
		var created, updated string
		var peers []byte
		if err := rows.Scan(&v.ID, &v.Revision, &v.Name, &v.Instructions, &v.DefaultModelRef, &v.IsDefault,
			&created, &updated, &v.Specialty, &v.WebSearch, &v.FetchContent,
			&v.ScheduledWebSearch, &v.ScheduledFetchContent, &peers); err != nil {
			return nil, wrapStorageErr("storage.bot_scan_failed", err)
		}
		if err := json.Unmarshal(peers, &v.PartnerIDs); err != nil {
			return nil, wrapStorageErr("storage.bot_scan_failed", err)
		}
		if v.CreatedAt, err = parseTime(created); err != nil {
			return nil, err
		}
		if v.UpdatedAt, err = parseTime(updated); err != nil {
			return nil, err
		}
		views = append(views, v)
	}
	return views, rows.Err()
}

func (r *botRepo) Create(ctx context.Context, bot storage.Bot) error {
	now := time.Now().UTC()
	if bot.Revision <= 0 {
		bot.Revision = 1
	}
	if bot.CreatedAt.IsZero() {
		bot.CreatedAt = now
	}
	if bot.UpdatedAt.IsZero() {
		bot.UpdatedAt = bot.CreatedAt
	}
	isDefault := 0
	if bot.IsDefault {
		isDefault = 1
	}
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO bots (id, revision, name, instructions, default_model_ref, is_default, created_at, updated_at,specialty)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?,?)
	`, bot.ID, bot.Revision, bot.Name, bot.Instructions, bot.DefaultModelRef, isDefault, formatTime(bot.CreatedAt), formatTime(bot.UpdatedAt), bot.Specialty)
	if err != nil {
		return wrapStorageErr("storage.bot_create_failed", err)
	}
	return nil
}

func (r *botRepo) Update(ctx context.Context, bot storage.Bot) (storage.Bot, error) {
	row := r.q.QueryRowContext(ctx, `
		UPDATE bots
		SET name=?, instructions=?, default_model_ref=?, specialty=?, revision=revision+1, updated_at=?
		WHERE id=? RETURNING `+botColumns,
		bot.Name, bot.Instructions, bot.DefaultModelRef, bot.Specialty, formatTime(time.Now()), bot.ID)
	updated, err := scanBot(row.Scan)
	if err != nil && err != sql.ErrNoRows {
		return storage.Bot{}, wrapStorageErr("storage.bot_update_failed", err)
	}
	return updated, err
}

func (r *botRepo) Delete(ctx context.Context, id string) error {
	bot, err := r.Get(ctx, id)
	if err != nil {
		return err
	}
	if bot.IsDefault {
		return apperr.New(apperr.CodeToolDenied, "bot.cannot_delete_default")
	}
	var convCount int
	if err := r.q.QueryRowContext(ctx, `SELECT COUNT(1) FROM conversations WHERE bot_id = ?`, id).Scan(&convCount); err != nil {
		return wrapStorageErr("storage.bot_delete_failed", err)
	}
	if convCount > 0 {
		return apperr.New(apperr.CodeToolDenied, "bot.has_conversations")
	}
	if _, err := r.q.ExecContext(ctx, `DELETE FROM grants WHERE bot_id = ?`, id); err != nil {
		return wrapStorageErr("storage.bot_delete_failed", err)
	}
	if _, err := r.q.ExecContext(ctx, `DELETE FROM bots WHERE id = ?`, id); err != nil {
		return wrapStorageErr("storage.bot_delete_failed", err)
	}
	return nil
}
