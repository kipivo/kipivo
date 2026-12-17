package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

func scheduleTimes(state string, t time.Time) (any, any) {
	if t.IsZero() {
		return nil, nil
	}
	if state == storage.ScheduleActive {
		return formatTime(t), dueMillis(t)
	}
	return formatTime(t), nil
}

// Create and Replace also serve legacy callers outside an admission transaction.
func (r *scheduleRepo) Create(ctx context.Context, s storage.Schedule) error {
	if db, ok := r.q.(*sql.DB); ok {
		return (&Store{db: db}).WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error { return tx.Schedules().Create(ctx, s) })
	}
	if s.CreatedAt.IsZero() {
		s.CreatedAt = time.Now().UTC()
	}
	if s.UpdatedAt.IsZero() {
		s.UpdatedAt = s.CreatedAt
	}
	if s.State == "" {
		s.State = storage.SchedulePaused
		if s.Enabled {
			s.State = storage.ScheduleActive
		}
	}
	if s.Timezone == "" {
		s.Timezone = "UTC"
	}
	if s.MissedPolicy == "" {
		s.MissedPolicy = storage.MissedSkip
	}
	if s.Action == "" {
		s.Action = storage.ActionLegacy
		s.Rule.Kind = "cron"
	}
	s.Revision = 1
	timestamp, ms := scheduleTimes(s.State, s.NextRunAt)
	_, err := r.q.ExecContext(ctx, `INSERT INTO schedules(id,bot_id,conversation_id,origin_conversation_id,state,slots,next_run_at,next_due_ms,last_run_at,created_at,updated_at)
 VALUES (?,?,?,NULLIF(?,''),?,?,?,?,?,?,?)`, s.ID, s.BotID, nullString(s.ConversationID), s.OriginConversationID, s.State, s.Slots, timestamp, ms, formatNullTime(s.LastRunAt), formatTime(s.CreatedAt), formatTime(s.UpdatedAt))
	if err != nil {
		return wrapStorageErr("storage.schedule_create_failed", err)
	}
	return r.insertDefinition(ctx, s)
}

func (r *scheduleRepo) insertDefinition(ctx context.Context, s storage.Schedule) error {
	rule, err := json.Marshal(s.Rule)
	if err != nil {
		return err
	}
	_, err = r.q.ExecContext(ctx, `INSERT INTO schedule_definitions(schedule_id,revision,name,cron_expr,timezone,prompt,provider_id,model_id,missed_policy,action,rule,token_limit,require_search,config_hash)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, s.ID, s.Revision, s.Name, s.CronExpr, s.Timezone, s.Prompt, s.ProviderID, s.ModelID, s.MissedPolicy, s.Action, string(rule), s.TokenLimit, s.RequireSearch, s.ConfigHash)
	if err != nil {
		return wrapStorageErr("storage.schedule_create_failed", err)
	}
	return nil
}

func requireScheduleChange(res sql.Result, err error) error {
	if err != nil {
		return wrapStorageErr("storage.schedule_update_failed", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return apperr.New(apperr.CodeStaleSelection, "schedule.changed")
	}
	return nil
}

func (r *scheduleRepo) Replace(ctx context.Context, s storage.Schedule) error {
	if db, ok := r.q.(*sql.DB); ok {
		return (&Store{db: db}).WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error { return tx.Schedules().Replace(ctx, s) })
	}
	timestamp, ms := scheduleTimes(s.State, s.NextRunAt)
	if err := requireScheduleChange(r.q.ExecContext(ctx, `UPDATE schedules SET state=?,revision=revision+1,next_run_at=?,next_due_ms=?,slots=?,updated_at=?,
 conversation_id=CASE WHEN ?='legacy' THEN conversation_id END
 WHERE id=? AND revision=? AND bot_id=? AND coalesce(origin_conversation_id,'')=? AND state IN ('active','paused')`,
		s.State, timestamp, ms, s.Slots, formatTime(time.Now()), s.Action, s.ID, s.Revision, s.BotID, s.OriginConversationID)); err != nil {
		return err
	}
	s.Revision++
	return r.insertDefinition(ctx, s)
}

const scheduleSelect = `SELECT s.id,s.bot_id,s.conversation_id,d.name,d.cron_expr,d.timezone,d.prompt,
 d.provider_id,d.model_id,d.missed_policy,s.enabled,s.next_run_at,s.last_run_at,s.created_at,s.updated_at,
 coalesce(s.origin_conversation_id,''),d.revision,s.state,d.action,d.rule,s.slots,d.token_limit,d.require_search,d.config_hash
 FROM schedules s JOIN schedule_definitions d ON d.schedule_id=s.id AND d.revision=`

func scanSchedule(scanner interface{ Scan(dest ...any) error }) (storage.Schedule, error) {
	var s storage.Schedule
	var next, last sql.NullString
	var created, updated, rule string
	err := scanner.Scan(&s.ID, &s.BotID, &s.ConversationID, &s.Name, &s.CronExpr, &s.Timezone, &s.Prompt,
		&s.ProviderID, &s.ModelID, &s.MissedPolicy, &s.Enabled, &next, &last, &created, &updated, &s.OriginConversationID, &s.Revision,
		&s.State, &s.Action, &rule, &s.Slots, &s.TokenLimit, &s.RequireSearch, &s.ConfigHash)
	if err != nil {
		return storage.Schedule{}, err
	}
	if err = json.Unmarshal([]byte(rule), &s.Rule); err != nil {
		return storage.Schedule{}, err
	}
	if next.Valid {
		if s.NextRunAt, err = parseTime(next.String); err != nil {
			return storage.Schedule{}, err
		}
	}
	if s.LastRunAt, err = parseNullTime(last); err != nil {
		return storage.Schedule{}, err
	}
	if s.CreatedAt, err = parseTime(created); err != nil {
		return storage.Schedule{}, err
	}
	s.UpdatedAt, err = parseTime(updated)
	return s, err
}

func (r *scheduleRepo) Get(ctx context.Context, id string) (storage.Schedule, error) {
	return scanSchedule(r.q.QueryRowContext(ctx, scheduleSelect+"s.revision WHERE s.id=?", id))
}

func (r *scheduleRepo) Definition(ctx context.Context, id string, revision int64) (storage.Schedule, error) {
	return scanSchedule(r.q.QueryRowContext(ctx, scheduleSelect+"? WHERE s.id=?", revision, id))
}

func (r *scheduleRepo) list(ctx context.Context, clause string, args ...any) ([]storage.Schedule, error) {
	rows, err := r.q.QueryContext(ctx, scheduleSelect+"s.revision "+clause, args...)
	if err != nil {
		return nil, wrapStorageErr("storage.schedule_list_failed", err)
	}
	defer rows.Close()
	var items []storage.Schedule
	for rows.Next() {
		s, err := scanSchedule(rows)
		if err != nil {
			return nil, wrapStorageErr("storage.schedule_scan_failed", err)
		}
		items = append(items, s)
	}
	return items, rows.Err()
}

func (r *scheduleRepo) List(ctx context.Context) ([]storage.Schedule, error) {
	return r.list(ctx, "ORDER BY s.created_at DESC,s.id DESC")
}

func (r *scheduleRepo) ListDue(ctx context.Context, now time.Time) ([]storage.Schedule, error) {
	return r.list(ctx, `WHERE s.enabled=1 AND s.next_due_ms<=? ORDER BY s.next_due_ms,s.id LIMIT 64`, now.UnixMilli())
}

func (r *scheduleRepo) NextDue(ctx context.Context) (time.Time, error) {
	var ms sql.NullInt64
	err := r.q.QueryRowContext(ctx, "SELECT min(next_due_ms) FROM schedules WHERE enabled=1").Scan(&ms)
	if err != nil || !ms.Valid {
		return time.Time{}, err
	}
	return time.UnixMilli(ms.Int64).UTC(), nil
}

func (r *scheduleRepo) SetEnabled(ctx context.Context, id string, enabled bool, next time.Time) (storage.Schedule, error) {
	// The legacy switch cannot reinstate a reviewed or spent schedule.
	state := storage.SchedulePaused
	if enabled {
		state = storage.ScheduleActive
	}
	timestamp, ms := scheduleTimes(state, next)
	err := requireScheduleChange(r.q.ExecContext(ctx, `UPDATE schedules SET state=?,next_run_at=?,next_due_ms=?,updated_at=?
 WHERE id=? AND state IN ('paused','active') AND EXISTS(SELECT 1 FROM schedule_definitions d WHERE d.schedule_id=schedules.id AND d.revision=schedules.revision AND d.action='legacy')`,
		state, timestamp, ms, formatTime(time.Now()), id))
	if err != nil {
		return storage.Schedule{}, err
	}
	return r.Get(ctx, id)
}

// Advance only the exact cursor that the claiming transaction observed.
func (r *scheduleRepo) Advance(ctx context.Context, current storage.Schedule, state string, next time.Time, slots int64, last *time.Time) error {
	timestamp, ms := scheduleTimes(state, next)
	return requireScheduleChange(r.q.ExecContext(ctx, `UPDATE schedules SET state=?,next_run_at=?,next_due_ms=?,slots=?,last_run_at=coalesce(?,last_run_at),updated_at=?
 WHERE id=? AND enabled=1 AND revision=? AND slots=? AND next_due_ms=?`, state, timestamp, ms, slots, formatNullTime(last), formatTime(time.Now()), current.ID, current.Revision, current.Slots, dueMillis(current.NextRunAt)))
}

func (r *scheduleRepo) LinkConversation(ctx context.Context, id, conversationID string) error {
	return requireScheduleChange(r.q.ExecContext(ctx, `UPDATE schedules SET conversation_id=? WHERE id=? AND origin_conversation_id IS NULL
 AND EXISTS(SELECT 1 FROM conversations WHERE id=? AND bot_id=schedules.bot_id AND scheduled_occurrence_id IS NULL)
 AND EXISTS(SELECT 1 FROM schedule_definitions WHERE schedule_id=schedules.id AND revision=schedules.revision AND action='legacy')`, conversationID, id, conversationID))
}

func (r *scheduleRepo) Receipt(ctx context.Context, id string) (storage.ScheduleReceipt, error) {
	var v storage.ScheduleReceipt
	err := r.q.QueryRowContext(ctx, `SELECT request_id,coalesce(review_id,''),operation,fingerprint,schedule_id,revision,coalesce(occurrence_id,''),coalesce(due_ms,0)
 FROM schedule_receipts WHERE request_id=?`, id).Scan(&v.RequestID, &v.ReviewID, &v.Operation, &v.Fingerprint, &v.ScheduleID, &v.Revision, &v.OccurrenceID, &v.DueMS)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return storage.ScheduleReceipt{}, wrapStorageErr("storage.schedule_receipt_failed", err)
	}
	return v, err
}
func (r *scheduleRepo) SaveReceipt(ctx context.Context, v storage.ScheduleReceipt) error {
	_, err := r.q.ExecContext(ctx, `INSERT INTO schedule_receipts(request_id,review_id,operation,fingerprint,schedule_id,revision,occurrence_id,due_ms)
 VALUES(?,NULLIF(?,''),?,?,?,?,NULLIF(?,''),NULLIF(?,0))`, v.RequestID, v.ReviewID, v.Operation, v.Fingerprint, v.ScheduleID, v.Revision, v.OccurrenceID, v.DueMS)
	if err != nil {
		return wrapStorageErr("storage.schedule_receipt_failed", err)
	}
	return nil
}
