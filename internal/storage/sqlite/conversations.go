package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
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
	var err error
	if conv.PinnedAt != nil {
		_, err = r.q.ExecContext(ctx, `
			INSERT INTO conversations (id, bot_id, title, pinned_at, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, conv.ID, conv.BotID, conv.Title, formatNullTime(conv.PinnedAt), nullString(conv.ActiveLeafMessageID), conv.SelectionRevision, conv.NextPosition, formatTime(conv.LastActivityAt), formatTime(conv.CreatedAt))
	} else {
		_, err = r.q.ExecContext(ctx, `
			INSERT INTO conversations (id, bot_id, title, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`, conv.ID, conv.BotID, conv.Title, nullString(conv.ActiveLeafMessageID), conv.SelectionRevision, conv.NextPosition, formatTime(conv.LastActivityAt), formatTime(conv.CreatedAt))
	}
	if err != nil {
		return wrapStorageErr("storage.conversation_create_failed", err)
	}
	return nil
}

func scanConversation(scan func(dest ...any) error) (storage.Conversation, error) {
	var (
		c          storage.Conversation
		pinnedRaw  sql.NullString
		activeLeaf sql.NullString
		lastRaw    string
		createdRaw string
	)
	if err := scan(&c.ID, &c.BotID, &c.Title, &pinnedRaw, &activeLeaf, &c.SelectionRevision, &c.NextPosition, &lastRaw, &createdRaw); err != nil {
		return storage.Conversation{}, err
	}
	var err error
	if c.PinnedAt, err = parseNullTime(pinnedRaw); err != nil {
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

func (r *conversationRepo) Get(ctx context.Context, id string) (storage.Conversation, error) {
	row := r.q.QueryRowContext(ctx, `
		SELECT id, bot_id, title, pinned_at, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at
		FROM conversations WHERE id = ? AND scheduled_occurrence_id IS NULL
	`, id)
	return scanConversation(row.Scan)
}

// Only the linked worker can append to a private execution conversation.
func (r *conversationRepo) GetForRun(ctx context.Context, id, runID string) (storage.Conversation, error) {
	row := r.q.QueryRowContext(ctx, `SELECT id,bot_id,title,pinned_at,active_leaf_message_id,selection_revision,next_position,last_activity_at,created_at
    FROM conversations c WHERE c.id=? AND (scheduled_occurrence_id IS NULL OR EXISTS(
    SELECT 1 FROM schedule_occurrences o WHERE o.id=c.scheduled_occurrence_id AND o.run_id=? AND o.status='running'))`, id, runID)
	return scanConversation(row.Scan)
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
		parts := strings.Split(cursor, "|")
		switch {
		case len(parts) == 4 && parts[0] == "p" && parts[1] != "" && parts[2] != "" && parts[3] != "":
			pinnedAt, lastActivity, cursorID := parts[1], parts[2], parts[3]
			rows, err = r.q.QueryContext(ctx, `
				SELECT id, bot_id, title, pinned_at, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at
				FROM conversations
				WHERE scheduled_occurrence_id IS NULL AND (pinned_at IS NULL
				   OR (pinned_at < ?)
				   OR (pinned_at = ? AND last_activity_at < ?)
				   OR (pinned_at = ? AND last_activity_at = ? AND id < ?))
				ORDER BY pinned_at DESC, last_activity_at DESC, id DESC
				LIMIT ?
			`, pinnedAt, pinnedAt, lastActivity, pinnedAt, lastActivity, cursorID, limit+1)
		case len(parts) == 3 && parts[0] == "u" && parts[1] != "" && parts[2] != "":
			lastActivity, cursorID := parts[1], parts[2]
			rows, err = r.q.QueryContext(ctx, `
				SELECT id, bot_id, title, pinned_at, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at
				FROM conversations
				WHERE scheduled_occurrence_id IS NULL AND pinned_at IS NULL
				  AND ((last_activity_at < ?) OR (last_activity_at = ? AND id < ?))
				ORDER BY pinned_at DESC, last_activity_at DESC, id DESC
				LIMIT ?
			`, lastActivity, lastActivity, cursorID, limit+1)
		default:
			return nil, "", apperr.New(apperr.CodeStorageUnavailable, "storage.invalid_cursor")
		}
	} else {
		rows, err = r.q.QueryContext(ctx, `
			SELECT id, bot_id, title, pinned_at, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at
			FROM conversations WHERE scheduled_occurrence_id IS NULL
			ORDER BY pinned_at DESC, last_activity_at DESC, id DESC
			LIMIT ?
		`, limit+1)
	}
	if err != nil {
		return nil, "", wrapStorageErr("storage.conversation_list_failed", err)
	}
	defer rows.Close()

	items := make([]storage.Conversation, 0, limit)
	for rows.Next() {
		c, err := scanConversation(rows.Scan)
		if err != nil {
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
		if last.PinnedAt != nil {
			nextCursor = "p|" + formatTime(*last.PinnedAt) + "|" + formatTime(last.LastActivityAt) + "|" + last.ID
		} else {
			nextCursor = "u|" + formatTime(last.LastActivityAt) + "|" + last.ID
		}
	}
	return items, nextCursor, nil
}

// UpdateMetadata applies only the supplied fields. In particular, an omitted
// pin leaves the existing pin timestamp and sidebar order intact.
func (r *conversationRepo) UpdateMetadata(ctx context.Context, id string, title *string, pinned *bool) (storage.Conversation, error) {
	var pinnedAt *time.Time
	if pinned != nil && *pinned {
		now := time.Now().UTC()
		pinnedAt = &now
	}
	row := r.q.QueryRowContext(ctx, `
 UPDATE conversations SET title=coalesce(?,title),
  pinned_at=CASE WHEN ? THEN ? ELSE pinned_at END
 WHERE id=? AND scheduled_occurrence_id IS NULL RETURNING id, bot_id, title, pinned_at, active_leaf_message_id, selection_revision, next_position, last_activity_at, created_at
 `, title, pinned != nil, formatNullTime(pinnedAt), id)
	conv, err := scanConversation(row.Scan)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return storage.Conversation{}, wrapStorageErr("storage.conversation_update_failed", err)
	}
	return conv, err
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
	result, err := r.q.ExecContext(ctx, `DELETE FROM conversations WHERE id=? AND scheduled_occurrence_id IS NULL AND NOT EXISTS
 (SELECT 1 FROM schedules s JOIN schedule_occurrences o ON o.schedule_id=s.id
  WHERE s.origin_conversation_id=conversations.id AND o.status IN ('running','pending')) AND NOT EXISTS
 (SELECT 1 FROM runs WHERE conversation_id=? AND status IN ('queued','running','waiting_approval'))`, id, id)
	if err != nil {
		return wrapStorageErr("storage.conversation_delete_failed", err)
	}
	if n, e := result.RowsAffected(); e != nil || n != 0 {
		return e
	}
	// A missing or private row is already absent from the user's conversation
	// list. Only a visible conversation may disclose a blocking run.
	var activeRunID string
	err = r.q.QueryRowContext(ctx, `SELECT coalesce((SELECT id FROM runs
 WHERE conversation_id=c.id AND status IN ('queued','running','waiting_approval') LIMIT 1), '')
 FROM conversations c WHERE c.id=? AND c.scheduled_occurrence_id IS NULL`, id).Scan(&activeRunID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return wrapStorageErr("storage.conversation_delete_check_failed", err)
	}
	e := apperr.New(apperr.CodeRunBusy, "chat.delete_active_run")
	e.RunID = activeRunID
	return e
}

// Summary returns the last generated prefix, or a zero value on a cache miss.
func (r *conversationRepo) Summary(ctx context.Context, id string) (storage.ConversationSummary, error) {
	var s storage.ConversationSummary
	err := r.q.QueryRowContext(ctx, `SELECT conversation_id,end_message_id,message_count,bot_revision,
		provider_id,model_id,version,fingerprint,content FROM conversation_summaries WHERE conversation_id=?`, id).
		Scan(&s.ConversationID, &s.EndMessageID, &s.MessageCount, &s.BotRevision, &s.ProviderID, &s.ModelID, &s.Version, &s.Fingerprint, &s.Text)
	if errors.Is(err, sql.ErrNoRows) {
		return storage.ConversationSummary{}, nil
	}
	return s, err
}

func (r *conversationRepo) SaveSummary(ctx context.Context, s storage.ConversationSummary) error {
	_, err := r.q.ExecContext(ctx, `INSERT INTO conversation_summaries
		(conversation_id,end_message_id,message_count,bot_revision,provider_id,model_id,version,fingerprint,content)
		VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET
		end_message_id=excluded.end_message_id,message_count=excluded.message_count,bot_revision=excluded.bot_revision,
		provider_id=excluded.provider_id,model_id=excluded.model_id,version=excluded.version,
		fingerprint=excluded.fingerprint,content=excluded.content`,
		s.ConversationID, s.EndMessageID, s.MessageCount, s.BotRevision, s.ProviderID, s.ModelID, s.Version, s.Fingerprint, s.Text)
	return err
}
