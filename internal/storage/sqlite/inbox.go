package sqlite

import (
	"context"
	"database/sql"
	"errors"

	"kipivo.local/kipivo/internal/storage"
)

type TaskResult struct {
	ID             string                   `json:"id"`
	Name           string                   `json:"name"`
	ScheduleID     string                   `json:"scheduleId"`
	Status         storage.OccurrenceStatus `json:"status"`
	Time           string                   `json:"time"`
	Unread         bool                     `json:"unread"`
	Reason         string                   `json:"reason"`
	ConversationID string                   `json:"conversationId"`
	MessageID      string                   `json:"messageId"`
	RunID          string                   `json:"runId"`
}

const unreadSQL = "seen=0 AND status NOT IN ('pending','running')"

func (s *Store) Unread(ctx context.Context) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, "SELECT count(*) FROM schedule_occurrences WHERE "+unreadSQL).Scan(&n)
	return n, err
}

func (s *Store) Inbox(ctx context.Context, focus, filter string, offset int) ([]TaskResult, error) {
	query := `SELECT o.id,s.name,s.id,o.status,o.updated_at,o.seen=0 AND o.status NOT IN ('pending','running'),
 coalesce(nullif(o.error_code,''),o.reason),coalesce(r.conversation_id,''),coalesce(m.id,r.input_message_id,''),coalesce(o.run_id,'')
 FROM schedule_occurrences o JOIN schedules s ON s.id=o.schedule_id
 LEFT JOIN runs r ON r.id=o.run_id AND r.bot_id=s.bot_id
 LEFT JOIN messages m ON m.producing_run_id=r.id AND m.conversation_id=r.conversation_id AND m.role='assistant'
 WHERE ?='' OR (?='unread' AND o.seen=0 AND o.status NOT IN ('pending','running')) OR o.status=?
 ORDER BY (o.id=?) DESC,o.updated_at DESC,o.id DESC LIMIT 25 OFFSET ?`
	rows, err := s.db.QueryContext(ctx, query, filter, filter, filter, focus, max(0, offset))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []TaskResult{}
	for rows.Next() {
		var item TaskResult
		if err := rows.Scan(&item.ID, &item.Name, &item.ScheduleID, &item.Status, &item.Time, &item.Unread, &item.Reason, &item.ConversationID, &item.MessageID, &item.RunID); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
func (s *Store) MarkRead(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, "UPDATE schedule_occurrences SET seen=1 WHERE "+unreadSQL+" AND id=?", id)
	return err
}
func (s *Store) Notifications(ctx context.Context) (bool, error) {
	var on bool
	err := s.db.QueryRowContext(ctx, "SELECT value FROM automation_settings WHERE key='notifications'").Scan(&on)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return on, err
}
func (s *Store) SaveNotifications(ctx context.Context, on bool) error {
	_, err := s.db.ExecContext(ctx, "INSERT INTO automation_settings(key,value) VALUES('notifications',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", on)
	return err
}
