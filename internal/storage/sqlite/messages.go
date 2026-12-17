package sqlite

import (
	"context"
	"database/sql"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

type messageRepo struct{ q querier }

// The stored floor may lag behind the last message. Use the covering
// conversation/position index without reading any message bodies or parts.
func (r *messageRepo) NextPosition(ctx context.Context, conversationID string) (int64, error) {
	var next int64
	err := r.q.QueryRowContext(ctx, `
		SELECT max(1, next_position, coalesce((
			SELECT max(position) FROM messages WHERE conversation_id = conversations.id
		), 0) + 1)
		FROM conversations WHERE id = ?
	`, conversationID).Scan(&next)
	return next, err
}

func (r *messageRepo) Create(ctx context.Context, msg storage.Message) error {
	if msg.CreatedAt.IsZero() {
		msg.CreatedAt = time.Now().UTC()
	}
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO messages (
			id, conversation_id, parent_message_id, role, position,
			producing_run_id, completion_state, last_selected_child_id, local_edit, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, msg.ID, msg.ConversationID, nullString(msg.ParentMessageID), string(msg.Role), msg.Position,
		nullString(msg.ProducingRunID), string(msg.CompletionState), nullString(msg.LastSelectedChildID),
		nullString(msg.LocalEdit), formatTime(msg.CreatedAt))
	if err != nil {
		return wrapStorageErr("storage.message_create_failed", err)
	}
	for _, part := range msg.Parts {
		if part.MessageID == "" {
			part.MessageID = msg.ID
		}
		if err := r.AppendPart(ctx, part); err != nil {
			return err
		}
	}
	return nil
}

func (r *messageRepo) Get(ctx context.Context, id string) (storage.Message, error) {
	var (
		m              storage.Message
		parentID       sql.NullString
		role           string
		producingRunID sql.NullString
		completion     string
		lastChildID    sql.NullString
		localEdit      sql.NullString
		createdRaw     string
	)
	err := r.q.QueryRowContext(ctx, `
		SELECT id, conversation_id, parent_message_id, role, position,
		       producing_run_id, completion_state, last_selected_child_id, local_edit, created_at
		FROM messages WHERE id = ?
	`, id).Scan(&m.ID, &m.ConversationID, &parentID, &role, &m.Position,
		&producingRunID, &completion, &lastChildID, &localEdit, &createdRaw)
	if err != nil {
		return storage.Message{}, err
	}
	m.ParentMessageID = stringPtr(parentID)
	m.Role = storage.MessageRole(role)
	m.ProducingRunID = stringPtr(producingRunID)
	m.CompletionState = storage.CompletionState(completion)
	m.LastSelectedChildID = stringPtr(lastChildID)
	m.LocalEdit = stringPtr(localEdit)
	if m.CreatedAt, err = parseTime(createdRaw); err != nil {
		return storage.Message{}, err
	}
	parts, err := r.listParts(ctx, m.ID)
	if err != nil {
		return storage.Message{}, err
	}
	m.Parts = parts
	return m, nil
}

func (r *messageRepo) ListByConversation(ctx context.Context, conversationID string) ([]storage.Message, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT id, conversation_id, parent_message_id, role, position,
		       producing_run_id, completion_state, last_selected_child_id, local_edit, created_at
		FROM messages
		WHERE conversation_id = ?
		ORDER BY position ASC, id ASC
	`, conversationID)
	if err != nil {
		return nil, wrapStorageErr("storage.message_list_failed", err)
	}
	defer rows.Close()

	var msgs []storage.Message
	for rows.Next() {
		var (
			m              storage.Message
			parentID       sql.NullString
			role           string
			producingRunID sql.NullString
			completion     string
			lastChildID    sql.NullString
			localEdit      sql.NullString
			createdRaw     string
		)
		if err := rows.Scan(&m.ID, &m.ConversationID, &parentID, &role, &m.Position,
			&producingRunID, &completion, &lastChildID, &localEdit, &createdRaw); err != nil {
			return nil, err
		}
		m.ParentMessageID = stringPtr(parentID)
		m.Role = storage.MessageRole(role)
		m.ProducingRunID = stringPtr(producingRunID)
		m.CompletionState = storage.CompletionState(completion)
		m.LastSelectedChildID = stringPtr(lastChildID)
		m.LocalEdit = stringPtr(localEdit)
		if m.CreatedAt, err = parseTime(createdRaw); err != nil {
			return nil, err
		}
		msgs = append(msgs, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if len(msgs) == 0 {
		return msgs, nil
	}

	// Load all parts for the conversation in a single query.
	partRows, err := r.q.QueryContext(ctx, `
		SELECT p.message_id, p.ordinal, p.kind, p.content
		FROM message_parts p
		INNER JOIN messages m ON m.id = p.message_id
		WHERE m.conversation_id = ?
		ORDER BY p.message_id ASC, p.ordinal ASC
	`, conversationID)
	if err != nil {
		return nil, wrapStorageErr("storage.message_parts_list_failed", err)
	}
	defer partRows.Close()

	partsByMsg := make(map[string][]storage.MessagePart, len(msgs))
	for partRows.Next() {
		var (
			p    storage.MessagePart
			kind string
		)
		if err := partRows.Scan(&p.MessageID, &p.Ordinal, &kind, &p.Content); err != nil {
			return nil, err
		}
		p.Kind = storage.MessagePartKind(kind)
		partsByMsg[p.MessageID] = append(partsByMsg[p.MessageID], p)
	}
	if err := partRows.Err(); err != nil {
		return nil, err
	}

	for i := range msgs {
		msgs[i].Parts = partsByMsg[msgs[i].ID]
	}
	return msgs, nil
}

func (r *messageRepo) listParts(ctx context.Context, messageID string) ([]storage.MessagePart, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT message_id, ordinal, kind, content
		FROM message_parts
		WHERE message_id = ?
		ORDER BY ordinal ASC
	`, messageID)
	if err != nil {
		return nil, wrapStorageErr("storage.message_parts_list_failed", err)
	}
	defer rows.Close()

	var parts []storage.MessagePart
	for rows.Next() {
		var (
			p    storage.MessagePart
			kind string
		)
		if err := rows.Scan(&p.MessageID, &p.Ordinal, &kind, &p.Content); err != nil {
			return nil, err
		}
		p.Kind = storage.MessagePartKind(kind)
		parts = append(parts, p)
	}
	return parts, rows.Err()
}

func (r *messageRepo) UpdateLastSelectedChild(ctx context.Context, messageID string, childID string) error {
	_, err := r.q.ExecContext(ctx, `
		UPDATE messages SET last_selected_child_id = ? WHERE id = ?
	`, childID, messageID)
	if err != nil {
		return wrapStorageErr("storage.message_update_hint_failed", err)
	}
	return nil
}

func (r *messageRepo) SetLocalEdit(ctx context.Context, conversationID string, messageID string, content *string) error {
	res, err := r.q.ExecContext(ctx, `
		UPDATE messages
		SET local_edit = ?
		WHERE id = ? AND conversation_id = ? AND role = 'assistant'
	`, nullString(content), messageID, conversationID)
	if err != nil {
		return wrapStorageErr("storage.message_local_edit_failed", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (r *messageRepo) UpdateCompletionState(ctx context.Context, messageID string, state storage.CompletionState) error {
	_, err := r.q.ExecContext(ctx, `
		UPDATE messages SET completion_state = ? WHERE id = ?
	`, string(state), messageID)
	if err != nil {
		return wrapStorageErr("storage.message_completion_update_failed", err)
	}
	if state != storage.CompletionPending {
		if err := r.consolidateTextParts(ctx, messageID); err != nil {
			return err
		}
	}
	return nil
}

// consolidateTextParts merges consecutive streamed text deltas into a single
// part and refreshes messages_fts so cross-token search matches reliably.
func (r *messageRepo) consolidateTextParts(ctx context.Context, messageID string) error {
	rows, err := r.q.QueryContext(ctx, `
		SELECT ordinal, kind, content
		FROM message_parts
		WHERE message_id = ?
		ORDER BY ordinal ASC
	`, messageID)
	if err != nil {
		return wrapStorageErr("storage.message_parts_read_failed", err)
	}
	var parts []storage.MessagePart
	for rows.Next() {
		var (
			p    storage.MessagePart
			kind string
		)
		if err := rows.Scan(&p.Ordinal, &kind, &p.Content); err != nil {
			rows.Close()
			return wrapStorageErr("storage.message_parts_scan_failed", err)
		}
		p.MessageID = messageID
		p.Kind = storage.MessagePartKind(kind)
		parts = append(parts, p)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return wrapStorageErr("storage.message_parts_read_failed", err)
	}
	rows.Close()

	if len(parts) <= 1 {
		return nil
	}

	merged := make([]storage.MessagePart, 0, len(parts))
	for _, p := range parts {
		if p.Kind == storage.PartKindText && len(merged) > 0 && merged[len(merged)-1].Kind == storage.PartKindText {
			merged[len(merged)-1].Content += p.Content
			continue
		}
		p.Ordinal = len(merged)
		merged = append(merged, p)
	}
	if len(merged) == len(parts) {
		return nil
	}

	if _, err := r.q.ExecContext(ctx, `DELETE FROM messages_fts WHERE message_id = ?`, messageID); err != nil {
		return wrapStorageErr("storage.message_fts_cleanup_failed", err)
	}
	if _, err := r.q.ExecContext(ctx, `DELETE FROM message_parts WHERE message_id = ?`, messageID); err != nil {
		return wrapStorageErr("storage.message_parts_cleanup_failed", err)
	}
	for _, p := range merged {
		if err := r.AppendPart(ctx, p); err != nil {
			return err
		}
	}
	return nil
}

func (r *messageRepo) AppendPart(ctx context.Context, part storage.MessagePart) error {
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO message_parts (message_id, ordinal, kind, content)
		VALUES (?, ?, ?, ?)
	`, part.MessageID, part.Ordinal, string(part.Kind), part.Content)
	if err != nil {
		return wrapStorageErr("storage.message_part_append_failed", err)
	}
	return nil
}
