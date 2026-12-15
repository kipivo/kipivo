package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/storage"
)

type conversationRepo struct{ q querier }

func (r *conversationRepo) Create(ctx context.Context, conv storage.Conversation) error {
	if conv.BotID == "" {
		conv.BotID = DefaultBotID
	}
	if conv.SelectionRevision <= 0 {
		conv.SelectionRevision = 1
	}
	if conv.NextPosition <= 0 {
		conv.NextPosition = 1
	}
	now := time.Now().UTC()
	if conv.CreatedAt.IsZero() {
		conv.CreatedAt = now
	}
	if conv.LastActivityAt.IsZero() {
		conv.LastActivityAt = conv.CreatedAt
	}
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO conversations (id, bot_id, title, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`, conv.ID, conv.BotID, conv.Title, nullString(conv.ActiveLeafMessageID), conv.SelectionRevision, conv.NextPosition, formatTime(conv.LastActivityAt), formatTime(conv.CreatedAt))
	if err != nil {
		return wrapStorageErr("storage.conversation_create_failed", err)
	}
	return nil
}

func (r *conversationRepo) Get(ctx context.Context, id string) (storage.Conversation, error) {
	var (
		c          storage.Conversation
		activeLeaf sql.NullString
		lastRaw    string
		createdRaw string
	)
	err := r.q.QueryRowContext(ctx, `
		SELECT id, bot_id, title, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at
		FROM conversations WHERE id = ?
	`, id).Scan(&c.ID, &c.BotID, &c.Title, &activeLeaf, &c.SelectionRevision, &c.NextPosition, &lastRaw, &createdRaw)
	if err != nil {
		return storage.Conversation{}, err
	}
	c.ActiveLeafMessageID = stringPtr(activeLeaf)
	if c.LastActivityAt, err = parseTime(lastRaw); err != nil {
		return storage.Conversation{}, err
	}
	if c.CreatedAt, err = parseTime(createdRaw); err != nil {
		return storage.Conversation{}, err
	}
	return c, nil
}

func (r *conversationRepo) List(ctx context.Context, cursor string, limit int) ([]storage.Conversation, string, error) {
	if limit <= 0 {
		limit = 50
	}
	var (
		rows *sql.Rows
		err  error
	)
	if cursor != "" {
		cursorActivity, cursorID, ok := strings.Cut(cursor, "|")
		if !ok || cursorActivity == "" || cursorID == "" {
			return nil, "", apperr.New(apperr.CodeStorageUnavailable, "storage.invalid_cursor")
		}
		rows, err = r.q.QueryContext(ctx, `
			SELECT id, bot_id, title, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at
			FROM conversations
			WHERE (last_activity_at < ?) OR (last_activity_at = ? AND id < ?)
			ORDER BY last_activity_at DESC, id DESC
			LIMIT ?
		`, cursorActivity, cursorActivity, cursorID, limit+1)
	} else {
		rows, err = r.q.QueryContext(ctx, `
			SELECT id, bot_id, title, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at
			FROM conversations
			ORDER BY last_activity_at DESC, id DESC
			LIMIT ?
		`, limit+1)
	}
	if err != nil {
		return nil, "", wrapStorageErr("storage.conversation_list_failed", err)
	}
	defer rows.Close()

	items := make([]storage.Conversation, 0, limit)
	for rows.Next() {
		var (
			c          storage.Conversation
			activeLeaf sql.NullString
			lastRaw    string
			createdRaw string
		)
		if err := rows.Scan(&c.ID, &c.BotID, &c.Title, &activeLeaf, &c.SelectionRevision, &c.NextPosition, &lastRaw, &createdRaw); err != nil {
			return nil, "", err
		}
		c.ActiveLeafMessageID = stringPtr(activeLeaf)
		if c.LastActivityAt, err = parseTime(lastRaw); err != nil {
			return nil, "", err
		}
		if c.CreatedAt, err = parseTime(createdRaw); err != nil {
			return nil, "", err
		}
		items = append(items, c)
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}

	var nextCursor string
	if len(items) > limit {
		items = items[:limit]
		last := items[len(items)-1]
		nextCursor = formatTime(last.LastActivityAt) + "|" + last.ID
	}
	return items, nextCursor, nil
}

func (r *conversationRepo) UpdateSelection(ctx context.Context, id string, activeLeafID *string, expectedRevision int64) (int64, error) {
	if activeLeafID != nil {
		var exists int
		err := r.q.QueryRowContext(ctx, `
			SELECT 1 FROM messages WHERE id = ? AND conversation_id = ?
		`, *activeLeafID, id).Scan(&exists)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, apperr.New(apperr.CodeStorageUnavailable, "storage.leaf_not_in_conversation")
		}
		if err != nil {
			return 0, wrapStorageErr("storage.selection_validate_failed", err)
		}
	}

	nextRevision := expectedRevision + 1
	res, err := r.q.ExecContext(ctx, `
		UPDATE conversations
		SET active_leaf_message_id = ?, selection_revision = ?, last_activity_at = ?
		WHERE id = ? AND selection_revision = ?
	`, nullString(activeLeafID), nextRevision, formatTime(time.Now().UTC()), id, expectedRevision)
	if err != nil {
		return 0, wrapStorageErr("storage.selection_update_failed", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return 0, err
	}
	if affected == 0 {
		var exists int
		if err := r.q.QueryRowContext(ctx, `SELECT 1 FROM conversations WHERE id = ?`, id).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
			return 0, sql.ErrNoRows
		}
		return 0, apperr.New(apperr.CodeStaleSelection, "chat.stale_selection")
	}
	return nextRevision, nil
}

func (r *conversationRepo) Delete(ctx context.Context, id string) error {
	var activeRunID string
	err := r.q.QueryRowContext(ctx, `
		SELECT id FROM runs
		WHERE conversation_id = ? AND status IN ('queued', 'running', 'waiting_approval')
		LIMIT 1
	`, id).Scan(&activeRunID)
	if err == nil {
		e := apperr.New(apperr.CodeRunBusy, "chat.delete_active_run")
		e.RunID = activeRunID
		return e
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return wrapStorageErr("storage.conversation_delete_check_failed", err)
	}

	_, err = r.q.ExecContext(ctx, `DELETE FROM conversations WHERE id = ?`, id)
	if err != nil {
		return wrapStorageErr("storage.conversation_delete_failed", err)
	}
	return nil
}
