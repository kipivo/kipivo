package sqlite

import (
	"context"
	"database/sql"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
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

func (r *botRepo) Get(ctx context.Context, id string) (storage.Bot, error) {
	var (
		b          storage.Bot
		isDefault  int
		createdRaw string
		updatedRaw string
	)
	err := r.q.QueryRowContext(ctx, `
		SELECT id, revision, name, instructions, default_model_ref, is_default, created_at, updated_at, specialty
		FROM bots WHERE id = ?
	`, id).Scan(&b.ID, &b.Revision, &b.Name, &b.Instructions, &b.DefaultModelRef, &isDefault, &createdRaw, &updatedRaw, &b.Specialty)
	if err != nil {
		return storage.Bot{}, err
	}
	b.IsDefault = isDefault == 1
	if b.CreatedAt, err = parseTime(createdRaw); err != nil {
		return storage.Bot{}, err
	}
	if b.UpdatedAt, err = parseTime(updatedRaw); err != nil {
		return storage.Bot{}, err
	}
	return b, nil
}

func (r *botRepo) List(ctx context.Context) ([]storage.Bot, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT id, revision, name, instructions, default_model_ref, is_default, created_at, updated_at, specialty
		FROM bots
		ORDER BY is_default DESC, created_at ASC, id ASC
	`)
	if err != nil {
		return nil, wrapStorageErr("storage.bot_list_failed", err)
	}
	defer rows.Close()

	var out []storage.Bot
	for rows.Next() {
		var (
			b          storage.Bot
			isDefault  int
			createdRaw string
			updatedRaw string
		)
		if err := rows.Scan(&b.ID, &b.Revision, &b.Name, &b.Instructions, &b.DefaultModelRef, &isDefault, &createdRaw, &updatedRaw, &b.Specialty); err != nil {
			return nil, wrapStorageErr("storage.bot_scan_failed", err)
		}
		b.IsDefault = isDefault == 1
		if b.CreatedAt, err = parseTime(createdRaw); err != nil {
			return nil, err
		}
		if b.UpdatedAt, err = parseTime(updatedRaw); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		return nil, wrapStorageErr("storage.bot_list_failed", err)
	}
	return out, nil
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
	now := time.Now().UTC()
	res, err := r.q.ExecContext(ctx, `
		UPDATE bots
		SET name = ?, instructions = ?, default_model_ref = ?,specialty=?, revision = revision + 1, updated_at = ?
		WHERE id = ?
	`, bot.Name, bot.Instructions, bot.DefaultModelRef, bot.Specialty, formatTime(now), bot.ID)
	if err != nil {
		return storage.Bot{}, wrapStorageErr("storage.bot_update_failed", err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return storage.Bot{}, sql.ErrNoRows
	}
	return r.Get(ctx, bot.ID)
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
