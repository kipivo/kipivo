package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

func (r *conversationRepo) Draft(ctx context.Context, id string) (string, error) {
	var content string
	err := r.q.QueryRowContext(ctx, "SELECT content FROM conversation_drafts WHERE conversation_id=?", id).Scan(&content)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return content, err
}
func (r *conversationRepo) SaveDraft(ctx context.Context, id, content string) error {
	if content == "" {
		_, err := r.q.ExecContext(ctx, "DELETE FROM conversation_drafts WHERE conversation_id=?", id)
		return err
	}
	_, err := r.q.ExecContext(ctx, `INSERT INTO conversation_drafts(conversation_id,content) VALUES(?,?) ON CONFLICT(conversation_id) DO UPDATE SET content=excluded.content`, id, content)
	return err
}
func (r *conversationRepo) ClearAcceptedDraft(ctx context.Context, id, content string) error {
	current, err := r.Draft(ctx, id)
	if err != nil || strings.TrimSpace(current) != content {
		return err
	}
	return r.SaveDraft(ctx, id, "")
}
