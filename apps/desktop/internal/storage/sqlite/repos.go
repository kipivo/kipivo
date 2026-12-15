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

// --- BotRepository ---

type botRepo struct{ q querier }

func (r *botRepo) EnsureDefault(ctx context.Context) (storage.Bot, error) {
	now := time.Now().UTC()
	_, err := r.q.ExecContext(ctx, `
		INSERT OR IGNORE INTO bots (id, revision, name, instructions, default_model_ref, is_default, created_at, updated_at)
		VALUES (?, 1, ?, '', '', 1, ?, ?)
	`, DefaultBotID, DefaultBotName, formatTime(now), formatTime(now))
	if err != nil {
		return storage.Bot{}, wrapStorageErr("storage.bot_init_failed", err)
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
		SELECT id, revision, name, instructions, default_model_ref, is_default, created_at, updated_at
		FROM bots WHERE id = ?
	`, id).Scan(&b.ID, &b.Revision, &b.Name, &b.Instructions, &b.DefaultModelRef, &isDefault, &createdRaw, &updatedRaw)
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
		SELECT id, revision, name, instructions, default_model_ref, is_default, created_at, updated_at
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
		if err := rows.Scan(&b.ID, &b.Revision, &b.Name, &b.Instructions, &b.DefaultModelRef, &isDefault, &createdRaw, &updatedRaw); err != nil {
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
		INSERT INTO bots (id, revision, name, instructions, default_model_ref, is_default, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`, bot.ID, bot.Revision, bot.Name, bot.Instructions, bot.DefaultModelRef, isDefault, formatTime(bot.CreatedAt), formatTime(bot.UpdatedAt))
	if err != nil {
		return wrapStorageErr("storage.bot_create_failed", err)
	}
	return nil
}

func (r *botRepo) Update(ctx context.Context, bot storage.Bot) (storage.Bot, error) {
	now := time.Now().UTC()
	res, err := r.q.ExecContext(ctx, `
		UPDATE bots
		SET name = ?, instructions = ?, default_model_ref = ?, revision = revision + 1, updated_at = ?
		WHERE id = ?
	`, bot.Name, bot.Instructions, bot.DefaultModelRef, formatTime(now), bot.ID)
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

// --- ConversationRepository ---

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

// --- MessageRepository ---

type messageRepo struct{ q querier }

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

// --- RunRepository ---

type runRepo struct{ q querier }

func (r *runRepo) Create(ctx context.Context, run storage.Run) error {
	if run.CreatedAt.IsZero() {
		run.CreatedAt = time.Now().UTC()
	}
	var errCode sql.NullString
	if run.ErrorCode != nil {
		errCode = sql.NullString{String: string(*run.ErrorCode), Valid: true}
	}
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO runs (
			id, conversation_id, input_message_id, client_request_id, request_fingerprint,
			bot_id, bot_revision, trigger, provider_id, model_id, capability_revision,
			status, error_code, last_seq, previous_run_id, created_at, started_at, finished_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, run.ID, run.ConversationID, run.InputMessageID, run.ClientRequestID, run.RequestFingerprint,
		run.BotID, run.BotRevision, string(run.Trigger), run.ProviderID, run.ModelID, run.CapabilityRevision,
		string(run.Status), errCode, run.LastSeq, nullString(run.PreviousRunID),
		formatTime(run.CreatedAt), formatNullTime(run.StartedAt), formatNullTime(run.FinishedAt))
	if err != nil {
		return wrapStorageErr("storage.run_create_failed", err)
	}
	return nil
}

func scanRun(scanner interface{ Scan(dest ...any) error }) (storage.Run, error) {
	var (
		run         storage.Run
		trigger     string
		status      string
		errCode     sql.NullString
		prevRunID   sql.NullString
		createdRaw  string
		startedRaw  sql.NullString
		finishedRaw sql.NullString
	)
	err := scanner.Scan(
		&run.ID, &run.ConversationID, &run.InputMessageID, &run.ClientRequestID, &run.RequestFingerprint,
		&run.BotID, &run.BotRevision, &trigger, &run.ProviderID, &run.ModelID, &run.CapabilityRevision,
		&status, &errCode, &run.LastSeq, &prevRunID, &createdRaw, &startedRaw, &finishedRaw,
	)
	if err != nil {
		return storage.Run{}, err
	}
	run.Trigger = storage.RunTrigger(trigger)
	run.Status = storage.RunStatus(status)
	if errCode.Valid {
		code := apperr.Code(errCode.String)
		run.ErrorCode = &code
	}
	run.PreviousRunID = stringPtr(prevRunID)
	if run.CreatedAt, err = parseTime(createdRaw); err != nil {
		return storage.Run{}, err
	}
	if run.StartedAt, err = parseNullTime(startedRaw); err != nil {
		return storage.Run{}, err
	}
	if run.FinishedAt, err = parseNullTime(finishedRaw); err != nil {
		return storage.Run{}, err
	}
	return run, nil
}

const selectRunColumns = `
	id, conversation_id, input_message_id, client_request_id, request_fingerprint,
	bot_id, bot_revision, trigger, provider_id, model_id, capability_revision,
	status, error_code, last_seq, previous_run_id, created_at, started_at, finished_at
`

func (r *runRepo) Get(ctx context.Context, id string) (storage.Run, error) {
	return scanRun(r.q.QueryRowContext(ctx, `SELECT `+selectRunColumns+` FROM runs WHERE id = ?`, id))
}

func (r *runRepo) FindByClientRequest(ctx context.Context, clientRequestID string) (*storage.Run, error) {
	run, err := scanRun(r.q.QueryRowContext(ctx, `SELECT `+selectRunColumns+` FROM runs WHERE client_request_id = ?`, clientRequestID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &run, nil
}

func (r *runRepo) FindActiveByConversation(ctx context.Context, conversationID string) (*storage.Run, error) {
	run, err := scanRun(r.q.QueryRowContext(ctx, `
		SELECT `+selectRunColumns+`
		FROM runs
		WHERE conversation_id = ? AND status IN ('queued', 'running', 'waiting_approval')
		LIMIT 1
	`, conversationID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &run, nil
}

func (r *runRepo) ListActive(ctx context.Context) ([]storage.Run, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT `+selectRunColumns+`
		FROM runs
		WHERE status IN ('queued', 'running', 'waiting_approval')
		ORDER BY created_at ASC, id ASC
	`)
	if err != nil {
		return nil, wrapStorageErr("storage.run_list_active_failed", err)
	}
	defer rows.Close()

	var runs []storage.Run
	for rows.Next() {
		run, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		runs = append(runs, run)
	}
	return runs, rows.Err()
}

func (r *runRepo) ListUnattachedTerminalByInput(ctx context.Context, inputMessageIDs []string) ([]storage.Run, error) {
	if len(inputMessageIDs) == 0 {
		return nil, nil
	}
	placeholders := make([]string, len(inputMessageIDs))
	args := make([]any, len(inputMessageIDs))
	for i, id := range inputMessageIDs {
		placeholders[i] = "?"
		args[i] = id
	}
	rows, err := r.q.QueryContext(ctx, `
		SELECT `+selectRunColumns+`
		FROM runs r
		WHERE r.input_message_id IN (`+strings.Join(placeholders, ",")+`)
		  AND r.status IN ('blocked', 'failed', 'cancelled', 'interrupted')
		  AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.producing_run_id = r.id)
		ORDER BY r.created_at ASC, r.id ASC
	`, args...)
	if err != nil {
		return nil, wrapStorageErr("storage.run_list_unattached_failed", err)
	}
	defer rows.Close()

	var runs []storage.Run
	for rows.Next() {
		run, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		runs = append(runs, run)
	}
	return runs, rows.Err()
}

func (r *runRepo) UpdateStatus(ctx context.Context, runID string, from storage.RunStatus, to storage.RunStatus, errCode *string) error {
	now := formatTime(time.Now().UTC())
	var startedAt, finishedAt any
	if to == storage.RunStatusRunning {
		startedAt = now
	}
	if to.IsTerminal() {
		finishedAt = now
	}
	res, err := r.q.ExecContext(ctx, `
		UPDATE runs
		SET status = ?,
		    error_code = COALESCE(?, error_code),
		    started_at = COALESCE(started_at, ?),
		    finished_at = COALESCE(?, finished_at)
		WHERE id = ? AND status = ?
	`, string(to), nullString(errCode), startedAt, finishedAt, runID, string(from))
	if err != nil {
		return wrapStorageErr("storage.run_status_update_failed", err)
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

func (r *runRepo) AppendEvent(ctx context.Context, event storage.RunEvent) error {
	if event.CreatedAt.IsZero() {
		event.CreatedAt = time.Now().UTC()
	}
	payload := event.Payload
	if payload == nil {
		payload = []byte{}
	}
	if _, err := r.q.ExecContext(ctx, `
		INSERT INTO run_events (run_id, seq, kind, payload, created_at)
		VALUES (?, ?, ?, ?, ?)
	`, event.RunID, event.Seq, string(event.Kind), payload, formatTime(event.CreatedAt)); err != nil {
		return wrapStorageErr("storage.run_event_append_failed", err)
	}
	if _, err := r.q.ExecContext(ctx, `
		UPDATE runs SET last_seq = MAX(last_seq, ?) WHERE id = ?
	`, event.Seq, event.RunID); err != nil {
		return wrapStorageErr("storage.run_seq_advance_failed", err)
	}
	return nil
}

func (r *runRepo) ListEventsAfter(ctx context.Context, runID string, afterSeq int64) ([]storage.RunEvent, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT run_id, seq, kind, payload, created_at
		FROM run_events
		WHERE run_id = ? AND seq > ?
		ORDER BY seq ASC
	`, runID, afterSeq)
	if err != nil {
		return nil, wrapStorageErr("storage.run_event_list_failed", err)
	}
	defer rows.Close()

	var events []storage.RunEvent
	for rows.Next() {
		var (
			ev         storage.RunEvent
			kind       string
			createdRaw string
		)
		if err := rows.Scan(&ev.RunID, &ev.Seq, &kind, &ev.Payload, &createdRaw); err != nil {
			return nil, err
		}
		ev.Kind = storage.RunEventKind(kind)
		if ev.CreatedAt, err = parseTime(createdRaw); err != nil {
			return nil, err
		}
		events = append(events, ev)
	}
	return events, rows.Err()
}

// --- ProviderRepository ---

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

func nullString(s *string) sql.NullString {
	if s == nil {
		return sql.NullString{}
	}
	return sql.NullString{String: *s, Valid: true}
}

func stringPtr(ns sql.NullString) *string {
	if !ns.Valid {
		return nil
	}
	v := ns.String
	return &v
}

func wrapStorageErr(displayKey string, err error) error {
	var appErr *apperr.Error
	if errors.As(err, &appErr) {
		return err
	}
	e := apperr.New(apperr.CodeStorageUnavailable, displayKey)
	e.Cause = err
	return e
}
