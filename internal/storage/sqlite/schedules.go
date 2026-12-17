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

func (r *scheduleRepo) Create(ctx context.Context, s storage.Schedule) error {
	now := time.Now().UTC()
	if s.CreatedAt.IsZero() {
		s.CreatedAt = now
	}
	if s.UpdatedAt.IsZero() {
		s.UpdatedAt = s.CreatedAt
	}
	if s.Timezone == "" {
		s.Timezone = "UTC"
	}
	if s.MissedPolicy == "" {
		s.MissedPolicy = storage.MissedSkip
	}
	enabled := 0
	if s.Enabled {
		enabled = 1
	}
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO schedules (
			id, bot_id, conversation_id, name, cron_expr, timezone, prompt,
			provider_id, model_id, missed_policy, enabled, next_run_at, last_run_at,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		s.ID, s.BotID, nullString(s.ConversationID), s.Name, s.CronExpr, s.Timezone, s.Prompt,
		s.ProviderID, s.ModelID, string(s.MissedPolicy), enabled, formatTime(s.NextRunAt), formatNullTime(s.LastRunAt),
		formatTime(s.CreatedAt), formatTime(s.UpdatedAt),
	)
	if err != nil {
		return wrapStorageErr("storage.schedule_create_failed", err)
	}
	return nil
}

func scanSchedule(scanner interface{ Scan(dest ...any) error }) (storage.Schedule, error) {
	var (
		s          storage.Schedule
		convID     sql.NullString
		missedRaw  string
		enabledInt int
		nextRaw    string
		lastRaw    sql.NullString
		createdRaw string
		updatedRaw string
	)
	if err := scanner.Scan(
		&s.ID, &s.BotID, &convID, &s.Name, &s.CronExpr, &s.Timezone, &s.Prompt,
		&s.ProviderID, &s.ModelID, &missedRaw, &enabledInt, &nextRaw, &lastRaw,
		&createdRaw, &updatedRaw,
	); err != nil {
		return storage.Schedule{}, err
	}
	if convID.Valid {
		v := convID.String
		s.ConversationID = &v
	}
	s.MissedPolicy = storage.MissedRunPolicy(missedRaw)
	s.Enabled = enabledInt == 1
	var err error
	if s.NextRunAt, err = parseTime(nextRaw); err != nil {
		return storage.Schedule{}, err
	}
	if s.LastRunAt, err = parseNullTime(lastRaw); err != nil {
		return storage.Schedule{}, err
	}
	if s.CreatedAt, err = parseTime(createdRaw); err != nil {
		return storage.Schedule{}, err
	}
	if s.UpdatedAt, err = parseTime(updatedRaw); err != nil {
		return storage.Schedule{}, err
	}
	return s, nil
}

func (r *scheduleRepo) Get(ctx context.Context, id string) (storage.Schedule, error) {
	row := r.q.QueryRowContext(ctx, `
		SELECT id, bot_id, conversation_id, name, cron_expr, timezone, prompt,
		       provider_id, model_id, missed_policy, enabled, next_run_at, last_run_at,
		       created_at, updated_at
		FROM schedules WHERE id = ?
	`, id)
	return scanSchedule(row)
}

func (r *scheduleRepo) List(ctx context.Context) ([]storage.Schedule, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT id, bot_id, conversation_id, name, cron_expr, timezone, prompt,
		       provider_id, model_id, missed_policy, enabled, next_run_at, last_run_at,
		       created_at, updated_at
		FROM schedules
		ORDER BY created_at DESC, id DESC
	`)
	if err != nil {
		return nil, wrapStorageErr("storage.schedule_list_failed", err)
	}
	defer rows.Close()

	out := []storage.Schedule{}
	for rows.Next() {
		s, err := scanSchedule(rows)
		if err != nil {
			return nil, wrapStorageErr("storage.schedule_scan_failed", err)
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func (r *scheduleRepo) ListDue(ctx context.Context, now time.Time) ([]storage.Schedule, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT id, bot_id, conversation_id, name, cron_expr, timezone, prompt,
		       provider_id, model_id, missed_policy, enabled, next_run_at, last_run_at,
		       created_at, updated_at
		FROM schedules
		WHERE enabled = 1 AND next_run_at <= ?
		ORDER BY next_run_at ASC, id ASC
	`, formatTime(now))
	if err != nil {
		return nil, wrapStorageErr("storage.schedule_due_failed", err)
	}
	defer rows.Close()

	out := []storage.Schedule{}
	for rows.Next() {
		s, err := scanSchedule(rows)
		if err != nil {
			return nil, wrapStorageErr("storage.schedule_scan_failed", err)
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func (r *scheduleRepo) SetEnabled(ctx context.Context, id string, enabled bool, nextRunAt time.Time) (storage.Schedule, error) {
	en := 0
	if enabled {
		en = 1
	}
	res, err := r.q.ExecContext(ctx, `
		UPDATE schedules SET enabled = ?, next_run_at = ?, updated_at = ?
		WHERE id = ?
	`, en, formatTime(nextRunAt), formatTime(time.Now().UTC()), id)
	if err != nil {
		return storage.Schedule{}, wrapStorageErr("storage.schedule_update_failed", err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return storage.Schedule{}, sql.ErrNoRows
	}
	return r.Get(ctx, id)
}

func (r *scheduleRepo) UpdateRunTimes(ctx context.Context, id string, nextRunAt time.Time, lastRunAt *time.Time, convID *string) error {
	_, err := r.q.ExecContext(ctx, `
		UPDATE schedules
		SET next_run_at = ?, last_run_at = COALESCE(?, last_run_at), conversation_id = COALESCE(?, conversation_id), updated_at = ?
		WHERE id = ?
	`, formatTime(nextRunAt), formatNullTime(lastRunAt), nullString(convID), formatTime(time.Now().UTC()), id)
	if err != nil {
		return wrapStorageErr("storage.schedule_update_failed", err)
	}
	return nil
}

func (r *scheduleRepo) Delete(ctx context.Context, id string) error {
	res, err := r.q.ExecContext(ctx, `DELETE FROM schedules WHERE id = ?`, id)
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
	res, err := r.q.ExecContext(ctx, `
		INSERT OR IGNORE INTO schedule_occurrences (
			id, schedule_id, scheduled_for, status, run_id, error_code, reason, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		occ.ID, occ.ScheduleID, formatTime(occ.ScheduledFor), string(occ.Status),
		nullString(occ.RunID), errCode, occ.Reason, formatTime(occ.CreatedAt), formatTime(occ.UpdatedAt),
	)
	if err != nil {
		return false, wrapStorageErr("storage.occurrence_create_failed", err)
	}
	affected, _ := res.RowsAffected()
	return affected == 1, nil
}

func (r *scheduleRepo) UpdateOccurrence(ctx context.Context, id string, status storage.OccurrenceStatus, runID *string, errCode *apperr.Code, reason string) error {
	var codeNS sql.NullString
	if errCode != nil && *errCode != "" {
		codeNS = sql.NullString{String: string(*errCode), Valid: true}
	}
	_, err := r.q.ExecContext(ctx, `
		UPDATE schedule_occurrences
		SET status = ?, run_id = COALESCE(?, run_id), error_code = ?, reason = ?, updated_at = ?
		WHERE id = ?
	`, string(status), nullString(runID), codeNS, reason, formatTime(time.Now().UTC()), id)
	if err != nil {
		return wrapStorageErr("storage.occurrence_update_failed", err)
	}
	return nil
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
 SELECT s.id, s.name, s.cron_expr, s.timezone, s.enabled, s.next_run_at,
   coalesce((SELECT status FROM schedule_occurrences WHERE schedule_id=s.id
             ORDER BY scheduled_for DESC, id DESC LIMIT 1), ''),
   s.id IS (SELECT schedule_id FROM schedule_occurrences WHERE id=? AND id<>'')
 FROM schedules s ORDER BY s.created_at DESC, s.id DESC`, focus)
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
		var next string
		if err := rows.Scan(&item.ID, &item.Name, &item.CronExpr, &item.Timezone, &item.Enabled, &next, &item.LatestStatus, &item.Focused); err != nil {
			return nil, wrapStorageErr("storage.schedule_scan_failed", err)
		}
		if item.NextRunAt, err = parseTime(next); err != nil {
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
                ORDER BY scheduled_for DESC, id DESC LIMIT 5)
 UNION SELECT id FROM schedule_occurrences WHERE id=? AND id<>''
 ) `+occurrenceSelect+`
 WHERE o.id IN (SELECT id FROM recent)
 ORDER BY scheduled_for DESC, id DESC`, string(raw), focus)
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
 EXISTS(SELECT 1 FROM schedule_retries WHERE original_id=o.id)
 FROM schedule_occurrences o
`

func (r *scheduleRepo) ListOccurrences(ctx context.Context, scheduleID string, limit int) ([]storage.ScheduleOccurrence, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	return r.occurrences(ctx, occurrenceSelect+`
 WHERE schedule_id = ? ORDER BY scheduled_for DESC, id DESC LIMIT ?`, scheduleID, limit)
}

func (r *scheduleRepo) occurrences(ctx context.Context, query string, args ...any) ([]storage.ScheduleOccurrence, error) {
	rows, err := r.q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, wrapStorageErr("storage.occurrence_list_failed", err)
	}
	defer rows.Close()

	out := []storage.ScheduleOccurrence{}
	for rows.Next() {
		var (
			o          storage.ScheduleOccurrence
			schedRaw   string
			statusRaw  string
			runID      sql.NullString
			errCode    sql.NullString
			createdRaw string
			updatedRaw string
		)
		if err := rows.Scan(&o.ID, &o.ScheduleID, &schedRaw, &statusRaw, &runID, &errCode, &o.Reason, &createdRaw, &updatedRaw, &o.RetryOf, &o.Retried); err != nil {
			return nil, wrapStorageErr("storage.occurrence_scan_failed", err)
		}
		o.Status = storage.OccurrenceStatus(statusRaw)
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
	res, err := r.q.ExecContext(ctx, `INSERT OR IGNORE INTO schedule_retries(original_id,attempt_id)
 SELECT id,? FROM schedule_occurrences WHERE schedule_id=? AND id=? AND status='failed'
 AND run_id IS NULL AND reason IN ('start_failed','conversation_prepare_failed')`, attemptID, scheduleID, originalID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return apperr.New(apperr.CodeStaleSelection, "schedule.retry_unavailable")
	}
	return nil
}
