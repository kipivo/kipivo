package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

type scheduleRepo struct{ q querier }

func (r *scheduleRepo) Delete(ctx context.Context, id string) error {
	res, err := r.q.ExecContext(ctx, `DELETE FROM schedules WHERE id = ? AND NOT EXISTS (
 SELECT 1 FROM schedule_occurrences WHERE schedule_id=schedules.id AND status IN ('running','pending'))`, id)
	if err != nil {
		return wrapStorageErr("storage.schedule_delete_failed", err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (r *scheduleRepo) CreateOccurrence(ctx context.Context, occ storage.ScheduleOccurrence) (bool, error) {
	now := time.Now().UTC()
	if occ.CreatedAt.IsZero() {
		occ.CreatedAt = now
	}
	if occ.UpdatedAt.IsZero() {
		occ.UpdatedAt = occ.CreatedAt
	}
	var errCode sql.NullString
	if occ.ErrorCode != nil && *occ.ErrorCode != "" {
		errCode = sql.NullString{String: string(*occ.ErrorCode), Valid: true}
	}
	if occ.Kind == "" {
		occ.Kind = "auto"
	}
	if occ.Revision == 0 {
		occ.Revision = 1
	}
	if occ.ScheduledFor.IsZero() {
		return false, apperr.New(apperr.CodeStorageUnavailable, "schedule.invalid_time")
	}
	if occ.Status != storage.OccurrenceRunning && occ.Status != storage.OccurrencePending && occ.FinishedAt == nil {
		occ.FinishedAt = &occ.UpdatedAt
	}
	res, err := r.q.ExecContext(ctx, `
 INSERT INTO schedule_occurrences(id,schedule_id,scheduled_for,status,run_id,error_code,reason,created_at,updated_at,
 revision,kind,due_ms,coalesced,result,started_at,finished_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(schedule_id,due_ms) WHERE kind='auto' DO NOTHING`,
		occ.ID, occ.ScheduleID, formatTime(occ.ScheduledFor), string(occ.Status),
		nullString(occ.RunID), errCode, occ.Reason, formatTime(occ.CreatedAt), formatTime(occ.UpdatedAt),
		occ.Revision, occ.Kind, dueMillis(occ.ScheduledFor), occ.Coalesced, occ.Result, formatNullTime(occ.StartedAt), formatNullTime(occ.FinishedAt))
	if err != nil {
		return false, wrapStorageErr("storage.occurrence_create_failed", err)
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func (r *scheduleRepo) Busy(ctx context.Context, scheduleID string) (bool, error) {
	var busy bool
	err := r.q.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM schedule_occurrences WHERE schedule_id=? AND status IN ('pending','running'))", scheduleID).Scan(&busy)
	return busy, err
}

func (r *scheduleRepo) LinkExecution(ctx context.Context, occurrenceID, conversationID, runID string) error {
	if err := requireScheduleChange(r.q.ExecContext(ctx, `UPDATE conversations SET scheduled_occurrence_id=? WHERE id=? AND scheduled_occurrence_id IS NULL
 AND EXISTS(SELECT 1 FROM runs r JOIN schedule_occurrences o ON o.id=? JOIN schedules s ON s.id=o.schedule_id
 WHERE r.id=? AND r.trigger='scheduled' AND r.conversation_id=conversations.id AND r.bot_id=s.bot_id AND conversations.bot_id=s.bot_id
 AND o.status='pending' AND o.run_id IS NULL AND s.origin_conversation_id IS NOT conversations.id)`, occurrenceID, conversationID, occurrenceID, runID)); err != nil {
		return err
	}
	return r.UpdateOccurrence(ctx, occurrenceID, storage.OccurrenceRunning, &runID, nil, "")
}

func (r *scheduleRepo) UpdateOccurrence(ctx context.Context, id string, status storage.OccurrenceStatus, runID *string, errCode *apperr.Code, reason string) error {
	var codeNS sql.NullString
	if errCode != nil && *errCode != "" {
		codeNS = sql.NullString{String: string(*errCode), Valid: true}
	}
	now := formatTime(time.Now())
	return requireScheduleChange(r.q.ExecContext(ctx, `UPDATE schedule_occurrences
 SET status=?, run_id=COALESCE(?, run_id), error_code=?, reason=CASE WHEN reason='late' AND ?='' THEN reason ELSE ? END, updated_at=?,
 started_at=CASE WHEN ?='running' THEN coalesce(started_at,?) ELSE started_at END,
 finished_at=CASE WHEN ? NOT IN ('running','pending') THEN ? END
 WHERE id=? AND status IN ('pending','running') AND (run_id IS NULL OR run_id=?) AND (?<>'running' OR status='pending')`,
		status, nullString(runID), codeNS, reason, reason, now, status, now, status, now, id, nullString(runID), status))
}

func (r *scheduleRepo) IsRunningOccurrence(ctx context.Context, occurrenceID, runID string) (bool, error) {
	var active bool
	err := r.q.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM schedule_occurrences WHERE id=? AND run_id=? AND status='running')`, occurrenceID, runID).Scan(&active)
	if err != nil {
		return false, wrapStorageErr("storage.occurrence_get_failed", err)
	}
	return active, nil
}

// ListSummaries reads the latest status through idx_schedule_occurrences_history.
// Read both queries inside one transaction so the summary matches expanded rows.
func (r *scheduleRepo) ListSummaries(ctx context.Context, expanded []string, focus string) ([]storage.ScheduleSummary, error) {
	rows, err := r.q.QueryContext(ctx, `
 SELECT s.id,d.name,d.cron_expr,d.timezone,s.enabled,coalesce(s.next_run_at,''),s.revision,s.state,d.action,d.rule,s.slots,
   coalesce((SELECT status FROM schedule_occurrences WHERE schedule_id=s.id
             ORDER BY due_ms DESC, id DESC LIMIT 1), ''),
   s.id IS (SELECT schedule_id FROM schedule_occurrences WHERE id=? AND id<>'')
 FROM schedules s JOIN schedule_definitions d ON d.schedule_id=s.id AND d.revision=s.revision ORDER BY s.created_at DESC, s.id DESC`, focus)
	if err != nil {
		return nil, wrapStorageErr("storage.schedule_list_failed", err)
	}
	defer rows.Close()
	items := []storage.ScheduleSummary{}
	visible := make(map[string]int, len(expanded)+1)
	for _, id := range expanded {
		visible[id] = -1
	}
	ids := make([]string, 0, len(expanded)+1)
	for rows.Next() {
		var item storage.ScheduleSummary
		var next, rule string
		if err := rows.Scan(&item.ID, &item.Name, &item.CronExpr, &item.Timezone, &item.Enabled, &next, &item.Revision, &item.State, &item.Action, &rule, &item.Slots, &item.LatestStatus, &item.Focused); err != nil {
			return nil, wrapStorageErr("storage.schedule_scan_failed", err)
		}
		if err = json.Unmarshal([]byte(rule), &item.Rule); err != nil {
			return nil, err
		}
		if next != "" {
			item.NextRunAt, err = parseTime(next)
		}
		if err != nil {
			return nil, err
		}
		if _, ok := visible[item.ID]; ok || item.Focused {
			visible[item.ID] = len(items)
			ids = append(ids, item.ID)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return items, nil
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	// Bound each index seek to five rows. A notification may target an older
	// occurrence, which should still appear once without loading the whole log.
	history, err := r.occurrences(ctx, `WITH recent AS (
 SELECT o.id FROM json_each(?) wanted CROSS JOIN schedule_occurrences o
 WHERE o.id IN (SELECT id FROM schedule_occurrences WHERE schedule_id=wanted.value
                ORDER BY due_ms DESC, id DESC LIMIT 5)
 UNION SELECT id FROM schedule_occurrences WHERE id=? AND id<>''
 ) `+occurrenceSelect+`
 WHERE o.id IN (SELECT id FROM recent)
 ORDER BY due_ms DESC, id DESC`, string(raw), focus)
	if err != nil {
		return nil, err
	}
	for _, occ := range history {
		if i, ok := visible[occ.ScheduleID]; ok && i >= 0 {
			items[i].History = append(items[i].History, occ)
		}
	}
	return items, nil
}

const occurrenceSelect = `SELECT id, schedule_id, scheduled_for, status, run_id, error_code, reason, created_at, updated_at,
 COALESCE((SELECT original_id FROM schedule_retries WHERE attempt_id=o.id),''),
 EXISTS(SELECT 1 FROM schedule_retries WHERE original_id=o.id),o.revision,o.kind,o.coalesced,o.result,
 o.seen=0 AND o.status NOT IN ('pending','running'),o.started_at,o.finished_at
 FROM schedule_occurrences o
`

func (r *scheduleRepo) ListOccurrences(ctx context.Context, scheduleID string, limit int) ([]storage.ScheduleOccurrence, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	return r.occurrences(ctx, occurrenceSelect+`
 WHERE schedule_id = ? ORDER BY due_ms DESC, id DESC LIMIT ?`, scheduleID, limit)
}

func (r *scheduleRepo) occurrences(ctx context.Context, query string, args ...any) ([]storage.ScheduleOccurrence, error) {
	rows, err := r.q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, wrapStorageErr("storage.occurrence_list_failed", err)
	}
	defer rows.Close()

	out := []storage.ScheduleOccurrence{}
	for rows.Next() {
		var started, finished sql.NullString
		var (
			o          storage.ScheduleOccurrence
			schedRaw   string
			statusRaw  string
			runID      sql.NullString
			errCode    sql.NullString
			createdRaw string
			updatedRaw string
		)
		if err := rows.Scan(&o.ID, &o.ScheduleID, &schedRaw, &statusRaw, &runID, &errCode, &o.Reason, &createdRaw, &updatedRaw, &o.RetryOf, &o.Retried, &o.Revision, &o.Kind, &o.Coalesced, &o.Result, &o.Unread, &started, &finished); err != nil {
			return nil, wrapStorageErr("storage.occurrence_scan_failed", err)
		}
		o.Status = storage.OccurrenceStatus(statusRaw)
		if o.StartedAt, err = parseNullTime(started); err != nil {
			return nil, err
		}
		if o.FinishedAt, err = parseNullTime(finished); err != nil {
			return nil, err
		}
		if runID.Valid {
			v := runID.String
			o.RunID = &v
		}
		if errCode.Valid {
			c := apperr.Code(errCode.String)
			o.ErrorCode = &c
		}
		if o.ScheduledFor, err = parseTime(schedRaw); err != nil {
			return nil, err
		}
		if o.CreatedAt, err = parseTime(createdRaw); err != nil {
			return nil, err
		}
		if o.UpdatedAt, err = parseTime(updatedRaw); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// LinkRetry accepts only attempts known to have failed before a run was created.
// The unique original ID prevents double-clicks and late clicks from replaying work.
func (r *scheduleRepo) LinkRetry(ctx context.Context, scheduleID, originalID, attemptID string) error {
	res, err := r.q.ExecContext(ctx, `INSERT INTO schedule_retries(original_id,attempt_id)
 SELECT id,? FROM schedule_occurrences WHERE schedule_id=? AND id=? AND status='failed'
 AND run_id IS NULL AND reason IN ('start_failed','conversation_prepare_failed','not_admitted')
 AND kind<>'retry' AND NOT EXISTS(SELECT 1 FROM schedule_retries WHERE attempt_id=schedule_occurrences.id)
 ON CONFLICT(original_id) DO NOTHING`, attemptID, scheduleID, originalID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return apperr.New(apperr.CodeStaleSelection, "schedule.retry_unavailable")
	}
	return nil
}

func (r *scheduleRepo) Occurrence(ctx context.Context, id string) (storage.ScheduleOccurrence, error) {
	rows, err := r.occurrences(ctx, occurrenceSelect+" WHERE o.id=?", id)
	if err != nil {
		return storage.ScheduleOccurrence{}, err
	}
	if len(rows) == 0 {
		return storage.ScheduleOccurrence{}, sql.ErrNoRows
	}
	return rows[0], nil
}

func (r *scheduleRepo) OpenOccurrences(ctx context.Context, after string) ([]storage.ScheduleOccurrence, error) {
	return r.occurrences(ctx, occurrenceSelect+" WHERE status IN ('pending','running') AND o.id>? ORDER BY o.id LIMIT 64", after)
}
