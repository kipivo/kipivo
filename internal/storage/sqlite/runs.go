package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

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

// The occurrence link distinguishes a private execution from an ordinary
// conversation, including CLI runs that share the scheduled permission scope.
const chatRunFrom = `
 FROM runs r JOIN conversations c ON c.id=r.conversation_id
 WHERE r.id=? AND c.scheduled_occurrence_id IS NULL`

func (r *runRepo) CheckChatRun(ctx context.Context, runID string) error {
	var exists int
	if err := r.q.QueryRowContext(ctx, `SELECT 1`+chatRunFrom, runID).Scan(&exists); err != nil {
		return wrapStorageErr("run.not_found", err)
	}
	return nil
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
	if db, ok := r.q.(*sql.DB); ok {
		return withinTx(ctx, db, func(ctx context.Context, tx storage.Tx) error {
			return tx.Runs().AppendEvent(ctx, event)
		})
	}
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

const snapshotPredicate = "kind IN ('run.usage','tool.requested','approval.required','tool.finished')"

func (r *runRepo) SnapshotEvents(ctx context.Context, runID string) ([]storage.RunEvent, error) {
	return r.events(ctx, `SELECT run_id,seq,kind,payload,created_at FROM run_events WHERE run_id=? AND `+snapshotPredicate+` ORDER BY seq`, runID)
}

func (r *runRepo) ListEventsAfter(ctx context.Context, runID string, afterSeq int64) ([]storage.RunEvent, error) {
	return r.events(ctx, `
		SELECT run_id, seq, kind, payload, created_at
		FROM run_events
		WHERE run_id = ? AND seq > ?
		ORDER BY seq ASC
	`, runID, afterSeq)
}

// ReplayChunk is for trusted in-process consumers that require original bytes.
// Always allow one event, including a legacy payload too large for the bridge.
func (r *runRepo) ReplayChunk(ctx context.Context, id string, after int64) ([]storage.RunEvent, error) {
	return r.events(ctx, `WITH sizes AS (
 SELECT seq,length(payload) AS n FROM run_events WHERE run_id=? AND seq>? ORDER BY seq LIMIT 32
 ), window AS (
 SELECT seq,row_number() OVER (ORDER BY seq) AS ordinal,sum(n) OVER (ORDER BY seq) AS bytes FROM sizes
 )
 SELECT run_id,seq,kind,payload,created_at FROM run_events WHERE run_id=? AND seq IN
 (SELECT seq FROM window WHERE ordinal=1 OR bytes<=262144) ORDER BY seq`, id, after, id)
}

func (r *runRepo) events(ctx context.Context, query string, args ...any) ([]storage.RunEvent, error) {
	rows, err := r.q.QueryContext(ctx, query, args...)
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

// Read the watermark and rows in one transaction at the bridge. Check size in
// SQL before materializing a large legacy payload and account for JSON/base64.
func (r *runRepo) EventPage(ctx context.Context, runID string, after int64) (storage.RunEventPage, error) {
	page := storage.RunEventPage{Events: []storage.RunEvent{}}
	if after < 0 || runID == "" || len(runID) > 256 {
		return page, apperr.New(apperr.CodeStaleSelection, "run.invalid_cursor")
	}
	err := r.q.QueryRowContext(ctx, `SELECT r.last_seq,r.status,c.selection_revision`+chatRunFrom, runID).Scan(&page.LastSeq, &page.Status, &page.SelectionRevision)
	if err != nil {
		return page, wrapStorageErr("run.not_found", err)
	}
	if after >= page.LastSeq {
		page.Reset = after > page.LastSeq
		return page, nil
	}
	const budget = 256 << 10
	rows, err := r.q.QueryContext(ctx, `SELECT seq,kind,CASE WHEN length(payload)<=? THEN payload END,created_at FROM run_events WHERE run_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT 64`, budget, runID, after, page.LastSeq)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	remaining := budget - 512
	for rows.Next() {
		item := storage.RunEvent{RunID: runID}
		var raw string
		if err = rows.Scan(&item.Seq, &item.Kind, &item.Payload, &raw); err != nil {
			return page, err
		}
		if item.Seq != after+1 || item.Payload == nil {
			page.Reset = true
			return page, nil
		}
		item.CreatedAt, err = parseTime(raw)
		if err != nil {
			return page, err
		}
		data, err := json.Marshal(item)
		if err != nil {
			return page, err
		}
		remaining -= len(data) + 1
		if remaining < 0 {
			break
		}
		page.Events = append(page.Events, item)
		after = item.Seq
	}
	page.Reset = len(page.Events) == 0
	return page, rows.Err()
}
