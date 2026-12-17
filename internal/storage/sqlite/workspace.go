package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

func escapeLike(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

func buildFTSQuery(raw string) string {
	fields := strings.Fields(strings.TrimSpace(raw))
	if len(fields) == 0 {
		return ""
	}
	quoted := make([]string, 0, len(fields))
	for _, f := range fields {
		clean := strings.ReplaceAll(f, `"`, `""`)
		quoted = append(quoted, `"`+clean+`"`)
	}
	return strings.Join(quoted, " ")
}

func (r *messageRepo) Search(ctx context.Context, query string, botID string, limit int) ([]storage.SearchHit, error) {
	trimmed := strings.TrimSpace(query)
	if trimmed == "" {
		return []storage.SearchHit{}, nil
	}
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	botID = strings.TrimSpace(botID)

	ftsExpr := buildFTSQuery(trimmed)
	var (
		rows *sql.Rows
		err  error
	)
	if botID != "" {
		rows, err = r.q.QueryContext(ctx, `
			SELECT messages_fts.message_id, messages_fts.conversation_id, c.title, messages_fts.bot_id, m.role,
			       snippet(messages_fts, 3, '', '', '…', 16), m.created_at
			FROM messages_fts
			JOIN messages m ON m.id = messages_fts.message_id
			JOIN conversations c ON c.id = messages_fts.conversation_id
			WHERE c.scheduled_occurrence_id IS NULL AND messages_fts MATCH ? AND messages_fts.bot_id = ?
			ORDER BY bm25(messages_fts), m.created_at DESC
			LIMIT ?
		`, ftsExpr, botID, limit*2)
	} else {
		rows, err = r.q.QueryContext(ctx, `
			SELECT messages_fts.message_id, messages_fts.conversation_id, c.title, messages_fts.bot_id, m.role,
			       snippet(messages_fts, 3, '', '', '…', 16), m.created_at
			FROM messages_fts
			JOIN messages m ON m.id = messages_fts.message_id
			JOIN conversations c ON c.id = messages_fts.conversation_id
			WHERE c.scheduled_occurrence_id IS NULL AND messages_fts MATCH ?
			ORDER BY bm25(messages_fts), m.created_at DESC
			LIMIT ?
		`, ftsExpr, limit*2)
	}
	if err != nil {
		return nil, wrapStorageErr("storage.search_failed", err)
	}
	defer rows.Close()

	hits, err := scanSearchHits(rows, limit)
	if err != nil {
		return nil, err
	}
	if len(hits) > 0 {
		return hits, nil
	}

	// Fallback substring match for CJK queries where unicode61 word segmentation
	// does not split individual characters.
	likePattern := "%" + escapeLike(trimmed) + "%"
	var fbRows *sql.Rows
	if botID != "" {
		fbRows, err = r.q.QueryContext(ctx, `
			SELECT m.id, m.conversation_id, c.title, c.bot_id, m.role, mp.content, m.created_at
			FROM message_parts mp
			JOIN messages m ON m.id = mp.message_id
			JOIN conversations c ON c.id = m.conversation_id
			WHERE c.scheduled_occurrence_id IS NULL AND mp.kind = 'text' AND mp.content LIKE ? ESCAPE '\' AND c.bot_id = ?
			GROUP BY m.id
			ORDER BY m.created_at DESC
			LIMIT ?
		`, likePattern, botID, limit)
	} else {
		fbRows, err = r.q.QueryContext(ctx, `
			SELECT m.id, m.conversation_id, c.title, c.bot_id, m.role, mp.content, m.created_at
			FROM message_parts mp
			JOIN messages m ON m.id = mp.message_id
			JOIN conversations c ON c.id = m.conversation_id
			WHERE c.scheduled_occurrence_id IS NULL AND mp.kind = 'text' AND mp.content LIKE ? ESCAPE '\'
			GROUP BY m.id
			ORDER BY m.created_at DESC
			LIMIT ?
		`, likePattern, limit)
	}
	if err != nil {
		return nil, wrapStorageErr("storage.search_failed", err)
	}
	defer fbRows.Close()
	return scanSearchHits(fbRows, limit)
}

func scanSearchHits(rows *sql.Rows, limit int) ([]storage.SearchHit, error) {
	hits := []storage.SearchHit{}
	seen := make(map[string]struct{})
	for rows.Next() {
		var (
			h          storage.SearchHit
			roleRaw    string
			createdRaw string
		)
		if err := rows.Scan(&h.MessageID, &h.ConversationID, &h.ConversationTitle, &h.BotID, &roleRaw, &h.Snippet, &createdRaw); err != nil {
			return nil, wrapStorageErr("storage.search_scan_failed", err)
		}
		if _, dup := seen[h.MessageID]; dup {
			continue
		}
		seen[h.MessageID] = struct{}{}
		h.Role = storage.MessageRole(roleRaw)
		if truncated, cut, _ := storage.TruncateUTF8(h.Snippet, 160); cut {
			h.Snippet = truncated + "…"
		}
		t, err := parseTime(createdRaw)
		if err != nil {
			return nil, err
		}
		h.CreatedAt = t
		hits = append(hits, h)
		if len(hits) >= limit {
			break
		}
	}
	if err := rows.Err(); err != nil {
		return nil, wrapStorageErr("storage.search_failed", err)
	}
	return hits, nil
}

// --- MemoryRepository ---

type memoryRepo struct{ q querier }

func (r *memoryRepo) ListByBot(ctx context.Context, botID string) ([]storage.BotMemory, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT id, bot_id, content, created_at, updated_at, source_message_id, replaces_id
		FROM bot_memories
		WHERE bot_id = ?
		ORDER BY created_at DESC, id DESC
	`, botID)
	if err != nil {
		return nil, wrapStorageErr("storage.memory_list_failed", err)
	}
	defer rows.Close()

	out := []storage.BotMemory{}
	for rows.Next() {
		var (
			m          storage.BotMemory
			createdRaw string
			updatedRaw string
		)
		if err := rows.Scan(&m.ID, &m.BotID, &m.Content, &createdRaw, &updatedRaw, &m.SourceMessageID, &m.ReplacesID); err != nil {
			return nil, wrapStorageErr("storage.memory_scan_failed", err)
		}
		if m.CreatedAt, err = parseTime(createdRaw); err != nil {
			return nil, err
		}
		if m.UpdatedAt, err = parseTime(updatedRaw); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, wrapStorageErr("storage.memory_list_failed", err)
	}
	return out, nil
}

func (r *memoryRepo) Create(ctx context.Context, mem storage.BotMemory) error {
	now := time.Now().UTC()
	if mem.CreatedAt.IsZero() {
		mem.CreatedAt = now
	}
	if mem.UpdatedAt.IsZero() {
		mem.UpdatedAt = mem.CreatedAt
	}
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO bot_memories (id, bot_id, content, created_at, updated_at,source_message_id,replaces_id)
		VALUES (?, ?, ?, ?, ?,?,?)
	`, mem.ID, mem.BotID, mem.Content, formatTime(mem.CreatedAt), formatTime(mem.UpdatedAt), mem.SourceMessageID, mem.ReplacesID)
	if err != nil {
		return wrapStorageErr("storage.memory_create_failed", err)
	}
	return nil
}

func (r *memoryRepo) Delete(ctx context.Context, botID string, memoryID string) error {
	res, err := r.q.ExecContext(ctx, `
		DELETE FROM bot_memories WHERE id = ? AND bot_id = ?
	`, memoryID, botID)
	if err != nil {
		return wrapStorageErr("storage.memory_delete_failed", err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return sql.ErrNoRows
	}
	return nil
}

// --- AttachmentRepository ---

type attachmentRepo struct{ q querier }

func (r *attachmentRepo) ListByConversation(ctx context.Context, conversationID string) ([]storage.Attachment, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT id, bot_id, conversation_id, name, mime_type, size_bytes, sha256, storage_path, excerpt, created_at
		FROM attachments
		WHERE conversation_id = ?
		ORDER BY created_at ASC, id ASC
	`, conversationID)
	if err != nil {
		return nil, wrapStorageErr("storage.attachment_list_failed", err)
	}
	defer rows.Close()

	out := []storage.Attachment{}
	for rows.Next() {
		var (
			a          storage.Attachment
			createdRaw string
		)
		if err := rows.Scan(&a.ID, &a.BotID, &a.ConversationID, &a.Name, &a.MimeType, &a.SizeBytes, &a.SHA256, &a.StoragePath, &a.Excerpt, &createdRaw); err != nil {
			return nil, wrapStorageErr("storage.attachment_scan_failed", err)
		}
		if a.CreatedAt, err = parseTime(createdRaw); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, wrapStorageErr("storage.attachment_list_failed", err)
	}
	return out, nil
}

func (r *attachmentRepo) Create(ctx context.Context, att storage.Attachment) error {
	now := time.Now().UTC()
	if att.CreatedAt.IsZero() {
		att.CreatedAt = now
	}
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO attachments (id, bot_id, conversation_id, name, mime_type, size_bytes, sha256, storage_path, excerpt, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, att.ID, att.BotID, att.ConversationID, att.Name, att.MimeType, att.SizeBytes, att.SHA256, att.StoragePath, att.Excerpt, formatTime(att.CreatedAt))
	if err != nil {
		return wrapStorageErr("storage.attachment_create_failed", err)
	}
	return nil
}

func (r *attachmentRepo) Delete(ctx context.Context, conversationID string, attachmentID string) (storage.Attachment, error) {
	var (
		a          storage.Attachment
		createdRaw string
	)
	err := r.q.QueryRowContext(ctx, `
		SELECT id, bot_id, conversation_id, name, mime_type, size_bytes, sha256, storage_path, excerpt, created_at
		FROM attachments
		WHERE id = ? AND conversation_id = ?
	`, attachmentID, conversationID).Scan(&a.ID, &a.BotID, &a.ConversationID, &a.Name, &a.MimeType, &a.SizeBytes, &a.SHA256, &a.StoragePath, &a.Excerpt, &createdRaw)
	if err != nil {
		return storage.Attachment{}, err
	}
	if a.CreatedAt, err = parseTime(createdRaw); err != nil {
		return storage.Attachment{}, err
	}
	if _, err := r.q.ExecContext(ctx, `DELETE FROM attachments WHERE id = ? AND conversation_id = ?`, attachmentID, conversationID); err != nil {
		return storage.Attachment{}, wrapStorageErr("storage.attachment_delete_failed", err)
	}
	return a, nil
}

func (r *attachmentRepo) PendingCleanupCount(ctx context.Context) (int, error) {
	var count int
	err := r.q.QueryRowContext(ctx, "SELECT count(*) FROM pending_file_cleanups").Scan(&count)
	return count, err
}

func (r *attachmentRepo) ListPendingCleanups(ctx context.Context) ([]storage.PendingFileCleanup, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT id, storage_path, attempts, last_error, created_at, updated_at
		FROM pending_file_cleanups
		ORDER BY created_at ASC, id ASC
	`)
	if err != nil {
		return nil, wrapStorageErr("storage.cleanup_list_failed", err)
	}
	defer rows.Close()

	out := []storage.PendingFileCleanup{}
	for rows.Next() {
		var (
			p          storage.PendingFileCleanup
			createdRaw string
			updatedRaw string
		)
		if err := rows.Scan(&p.ID, &p.StoragePath, &p.Attempts, &p.LastError, &createdRaw, &updatedRaw); err != nil {
			return nil, wrapStorageErr("storage.cleanup_scan_failed", err)
		}
		if p.CreatedAt, err = parseTime(createdRaw); err != nil {
			return nil, err
		}
		if p.UpdatedAt, err = parseTime(updatedRaw); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (r *attachmentRepo) CountByStoragePath(ctx context.Context, storagePath string) (int, error) {
	var count int
	if err := r.q.QueryRowContext(ctx, `SELECT COUNT(1) FROM attachments WHERE storage_path = ?`, storagePath).Scan(&count); err != nil {
		return 0, wrapStorageErr("storage.attachment_count_failed", err)
	}
	return count, nil
}

func (r *attachmentRepo) MarkCleanupDone(ctx context.Context, id string) error {
	_, err := r.q.ExecContext(ctx, `DELETE FROM pending_file_cleanups WHERE id = ?`, id)
	if err != nil {
		return wrapStorageErr("storage.cleanup_done_failed", err)
	}
	return nil
}

func (r *attachmentRepo) MarkCleanupFailed(ctx context.Context, id string, errMsg string) error {
	_, err := r.q.ExecContext(ctx, `
		UPDATE pending_file_cleanups
		SET attempts = attempts + 1, last_error = ?, updated_at = ?
		WHERE id = ?
	`, errMsg, formatTime(time.Now().UTC()), id)
	if err != nil {
		return wrapStorageErr("storage.cleanup_fail_update_failed", err)
	}
	return nil
}

func isWithinManagedAttachmentsDir(dataDir, targetPath string) bool {
	if strings.TrimSpace(dataDir) == "" || strings.TrimSpace(targetPath) == "" {
		return false
	}
	root := filepath.Clean(filepath.Join(dataDir, "attachments"))
	clean := filepath.Clean(targetPath)
	rel, err := filepath.Rel(root, clean)
	if err != nil {
		return false
	}
	if rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return false
	}
	return true
}

// SweepPendingCleanups unlinks unreferenced managed attachment copies inside
// <dataDir>/attachments/ and keeps failed items queued for retry after restart.
func SweepPendingCleanups(ctx context.Context, store storage.Store, dataDir string, removeFn func(string) error) (cleaned int, remaining int, err error) {
	if removeFn == nil {
		removeFn = os.Remove
	}
	pending, err := store.Attachments().ListPendingCleanups(ctx)
	if err != nil {
		return 0, 0, err
	}
	for _, item := range pending {
		if ctx.Err() != nil {
			remaining++
			continue
		}
		if !isWithinManagedAttachmentsDir(dataDir, item.StoragePath) {
			_ = store.Attachments().MarkCleanupFailed(ctx, item.ID, "outside_managed_attachments_dir")
			remaining++
			continue
		}
		refs, refErr := store.Attachments().CountByStoragePath(ctx, item.StoragePath)
		if refErr != nil {
			_ = store.Attachments().MarkCleanupFailed(ctx, item.ID, refErr.Error())
			remaining++
			continue
		}
		if refs > 0 {
			// Still referenced by another attachment row; clear cleanup entry without unlinking.
			_ = store.Attachments().MarkCleanupDone(ctx, item.ID)
			continue
		}
		rmErr := removeFn(item.StoragePath)
		if rmErr == nil || errors.Is(rmErr, os.ErrNotExist) {
			if doneErr := store.Attachments().MarkCleanupDone(ctx, item.ID); doneErr == nil {
				cleaned++
			} else {
				remaining++
			}
			continue
		}
		_ = store.Attachments().MarkCleanupFailed(ctx, item.ID, rmErr.Error())
		remaining++
	}
	return cleaned, remaining, nil
}
