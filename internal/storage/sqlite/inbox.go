package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

type TaskResult struct {
	BotID          string                   `json:"botId"`
	Action         string                   `json:"action"`
	Result         string                   `json:"result,omitempty"`
	DueMS          int64                    `json:"dueMs"`
	Coalesced      int64                    `json:"coalesced"`
	TokenLimit     int                      `json:"tokenLimit,omitempty"`
	InputTokens    *int                     `json:"inputTokens,omitempty"`
	OutputTokens   *int                     `json:"outputTokens,omitempty"`
	Estimated      bool                     `json:"estimated,omitempty"`
	ID             string                   `json:"id"`
	Name           string                   `json:"name"`
	ScheduleID     string                   `json:"scheduleId"`
	Status         storage.OccurrenceStatus `json:"status"`
	Time           string                   `json:"time"`
	Timezone       string                   `json:"timezone"`
	StartedAt      string                   `json:"startedAt,omitempty"`
	FinishedAt     string                   `json:"finishedAt,omitempty"`
	ErrorCode      string                   `json:"errorCode,omitempty"`
	Unread         bool                     `json:"unread"`
	Reason         string                   `json:"reason"`
	ConversationID string                   `json:"conversationId"`
	MessageID      string                   `json:"messageId"`
	RunID          string                   `json:"runId"`
}

const unreadSQL = "seen=0 AND status NOT IN ('pending','running')"

func (s *Store) Unread(ctx context.Context) (int, error) {
	return countUnread(ctx, s.db)
}

func countUnread(ctx context.Context, q querier) (int, error) {
	var n int
	err := q.QueryRowContext(ctx, "SELECT count(*) FROM schedule_occurrences WHERE "+unreadSQL).Scan(&n)
	return n, err
}

type InboxPage struct {
	Items   []TaskResult `json:"items"`
	Unread  int          `json:"unread"`
	HasMore bool         `json:"hasMore"`
}

const inboxPageSize = 25

// InboxPage returns the filtered rows and the global badge from one snapshot,
// including when the filter or offset leaves an empty page.
func (s *Store) InboxPage(ctx context.Context, focus, filter string, offset int) (InboxPage, error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return InboxPage{}, err
	}
	defer tx.Rollback()
	unread, err := countUnread(ctx, tx)
	if err != nil {
		return InboxPage{}, err
	}
	items, err := inboxItems(ctx, tx, focus, filter, offset, "")
	if err != nil {
		return InboxPage{}, err
	}
	if err := tx.Commit(); err != nil {
		return InboxPage{}, err
	}
	page := InboxPage{Items: items, Unread: unread, HasMore: len(items) > inboxPageSize}
	if page.HasMore {
		page.Items = items[:inboxPageSize]
	}
	return page, nil
}

type ConversationSchedules struct {
	Upcoming []storage.ScheduleSummary `json:"upcoming"`
	Results  []TaskResult              `json:"results"`
	Total    int                       `json:"total"`
}

// Timeline cards are a projection of the inbox rows. Reading the list
// never marks them seen or changes the origin's selected message.
func (s *Store) ConversationSchedules(ctx context.Context, id string) (ConversationSchedules, error) {
	var out ConversationSchedules
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	if err = tx.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM schedules WHERE origin_conversation_id=c.id)
    FROM conversations c WHERE c.id=? AND scheduled_occurrence_id IS NULL`, id).Scan(&out.Total); err != nil {
		return out, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT s.id,d.name,d.timezone,s.revision,s.state,d.action,s.next_due_ms
    FROM schedules s JOIN schedule_definitions d ON d.schedule_id=s.id AND d.revision=s.revision
    WHERE s.origin_conversation_id=? AND s.enabled=1 ORDER BY s.next_due_ms,s.id LIMIT 8`, id)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var item storage.ScheduleSummary
		var ms int64
		if err = rows.Scan(&item.ID, &item.Name, &item.Timezone, &item.Revision, &item.State, &item.Action, &ms); err != nil {
			return out, err
		}
		item.NextRunAt = time.UnixMilli(ms).UTC()
		item.Enabled = true
		out.Upcoming = append(out.Upcoming, item)
	}
	if err = rows.Err(); err != nil {
		return out, err
	}
	out.Results, err = inboxItems(ctx, tx, "", "", 0, id)
	if err != nil {
		return out, err
	}
	return out, tx.Commit()
}

func inboxItems(ctx context.Context, q querier, focus, filter string, offset int, origin string) ([]TaskResult, error) {
	query := `SELECT o.id,s.name,s.schedule_id,h.bot_id,o.status,o.updated_at,o.seen=0 AND o.status NOT IN ('pending','running'),
 o.reason,coalesce(o.error_code,''),s.timezone,coalesce(o.started_at,''),coalesce(o.finished_at,''),
 CASE WHEN s.action='legacy' THEN coalesce(r.conversation_id,'') ELSE coalesce(h.origin_conversation_id,'') END,
 CASE WHEN s.action='legacy' THEN coalesce(m.id,r.input_message_id,'') ELSE '' END,coalesce(o.run_id,''),
 s.action,o.due_ms,o.coalesced,s.token_limit,
 CASE WHEN s.action='agent.prompt' AND o.status='completed' THEN coalesce((
  SELECT group_concat(p.content,'' ORDER BY p.ordinal) FROM message_parts p WHERE p.message_id=m.id AND p.kind='text'),'') ELSE o.result END,
 (SELECT sum(json_extract(cast(metadata AS TEXT),'$.inputTokens')) FROM model_calls WHERE run_id=r.id),
 (SELECT sum(json_extract(cast(metadata AS TEXT),'$.outputTokens')) FROM model_calls WHERE run_id=r.id),
 EXISTS(SELECT 1 FROM model_calls WHERE run_id=r.id AND (json_extract(cast(metadata AS TEXT),'$.estimated')=1 OR json_extract(cast(metadata AS TEXT),'$.outputTokens') IS NULL))
 FROM schedule_occurrences o JOIN schedule_definitions s ON s.schedule_id=o.schedule_id AND s.revision=o.revision
 JOIN schedules h ON h.id=s.schedule_id
 LEFT JOIN runs r ON r.id=o.run_id AND r.bot_id=h.bot_id AND (s.action='legacy' OR EXISTS(
  SELECT 1 FROM conversations v WHERE v.id=r.conversation_id AND v.scheduled_occurrence_id=o.id))
 LEFT JOIN messages m ON m.producing_run_id=r.id AND m.conversation_id=r.conversation_id AND m.role='assistant'
 WHERE (?='' OR h.origin_conversation_id=?) AND (?='' OR (?='unread' AND o.seen=0 AND o.status NOT IN ('pending','running')) OR o.status=?)
 ORDER BY (o.id=?) DESC,o.updated_at DESC,o.id DESC LIMIT ? OFFSET ?`
	limit := inboxPageSize + 1
	if origin != "" {
		limit = 8
	}
	rows, err := q.QueryContext(ctx, query, origin, origin, filter, filter, filter, focus, limit, max(0, offset))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []TaskResult{}
	for rows.Next() {
		var item TaskResult
		if err := rows.Scan(&item.ID, &item.Name, &item.ScheduleID, &item.BotID, &item.Status, &item.Time, &item.Unread,
			&item.Reason, &item.ErrorCode, &item.Timezone, &item.StartedAt, &item.FinishedAt,
			&item.ConversationID, &item.MessageID, &item.RunID, &item.Action, &item.DueMS, &item.Coalesced, &item.TokenLimit,
			&item.Result, &item.InputTokens, &item.OutputTokens, &item.Estimated); err != nil {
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
