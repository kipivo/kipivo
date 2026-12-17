package sqlite

import (
	"context"
	"encoding/json"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

// Memories and attachments are immutable. A correction always allocates a
// new ID. A single indexed lookup per ID avoids loading any private content.
func (r *conversationRepo) ValidateSources(ctx context.Context, id string, s storage.ContextSnapshot) error {
	if s.BotRevision == 0 && len(s.SkillActivations) == 0 && len(s.MemoryIDs) == 0 && len(s.AttachmentIDs) == 0 {
		return nil
	}
	activations, _ := json.Marshal(s.SkillActivations)
	memories, _ := json.Marshal(s.MemoryIDs)
	attachments, _ := json.Marshal(s.AttachmentIDs)
	var valid bool
	err := r.q.QueryRowContext(ctx, `SELECT EXISTS(
      SELECT 1 FROM conversations c JOIN bots b ON b.id=c.bot_id
      WHERE c.id=? AND (?=0 OR b.revision=?)
      AND NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE j.value IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM bot_skills bs WHERE bs.bot_id=c.bot_id AND bs.activation=j.value))
      AND NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE j.value IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM bot_memories m WHERE m.id=j.value AND m.bot_id=c.bot_id))
      AND NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE j.value IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM attachments a WHERE a.id=j.value AND a.conversation_id=c.id AND a.bot_id=c.bot_id))
    )`, id, s.BotRevision, s.BotRevision, string(activations), string(memories), string(attachments)).Scan(&valid)
	if err != nil {
		return err
	}
	if !valid {
		return apperr.New(apperr.CodeContextChanged, "context.source_removed")
	}
	return nil
}

func (r *conversationRepo) StartCall(ctx context.Context, c storage.ModelCall) error {
	data, err := json.Marshal(c)
	if err != nil {
		return err
	}
	_, err = r.q.ExecContext(ctx, `INSERT INTO model_calls(id,conversation_id,run_id,status,metadata)
		VALUES(?,?,NULLIF(?,''),'running',?)`, c.ID, c.ConversationID, c.RunID, data)
	return err
}

func (r *conversationRepo) EndCall(ctx context.Context, c storage.ModelCall) error {
	data, err := json.Marshal(c)
	if err != nil {
		return err
	}
	res, err := r.q.ExecContext(ctx, `UPDATE model_calls SET status=?,metadata=?
		WHERE id=? AND conversation_id=? AND status='running'`, c.Status, data, c.ID, c.ConversationID)
	return requireTaskWrite(res, err)
}

// Older runs used PROVIDER_UNAVAILABLE for a length stop. Use the recorded
// limit of the failed chat turn, never today's settings or a token-count
// heuristic. Optional summary calls can truncate without failing the run.
func (r *conversationRepo) ChatOutputLimits(ctx context.Context, id string, runIDs []string) (map[string]int, error) {
	if len(runIDs) == 0 {
		return nil, nil
	}
	ids, err := json.Marshal(runIDs)
	if err != nil {
		return nil, err
	}
	rows, err := r.q.QueryContext(ctx, `SELECT c.run_id, json_extract(CAST(c.metadata AS TEXT),'$.snapshot.maxOutput')
		FROM model_calls c JOIN runs r ON r.id=c.run_id AND r.conversation_id=c.conversation_id
		WHERE c.conversation_id=? AND c.run_id IN (SELECT value FROM json_each(?))
		AND r.status='failed' AND r.error_code IN (?,?)
		AND c.status='truncated' AND json_extract(CAST(c.metadata AS TEXT),'$.kind') IN ('chat','tool_followup','delegation')`,
		id, string(ids), apperr.CodeOutputLimit, apperr.CodeProviderUnavailable)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	limits := make(map[string]int)
	for rows.Next() {
		var runID string
		var limit *int
		if err := rows.Scan(&runID, &limit); err != nil {
			return nil, err
		}
		// Zero records a service-side truncation with no local cap.
		if limit != nil && *limit >= 0 {
			limits[runID] = *limit
		}
	}
	return limits, rows.Err()
}

func (r *conversationRepo) Calls(ctx context.Context, id string, limit int) ([]storage.ModelCall, error) {
	rows, err := r.q.QueryContext(ctx, `SELECT c.metadata,c.status,
		COALESCE((SELECT id FROM messages WHERE producing_run_id=c.run_id AND conversation_id=c.conversation_id AND role='assistant' LIMIT 1),'')
		FROM model_calls c WHERE c.conversation_id=? ORDER BY c.rowid DESC LIMIT ?`, id, min(max(limit, 1), 100))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	calls := []storage.ModelCall{}
	for rows.Next() {
		call, err := readCall(rows)
		if err != nil {
			return nil, err
		}
		calls = append(calls, call)
	}
	return calls, rows.Err()
}

// Use the previous page's last ID as a cursor. Only headers cross the
// bridge, regardless of how many source IDs a call captured.
func (r *conversationRepo) CallPage(ctx context.Context, id, before string) (storage.CallPage, error) {
	const size = 25
	page := storage.CallPage{Items: []storage.CallHeader{}}
	query := `SELECT c.id,c.status,json_remove(CAST(c.metadata AS TEXT),'$.snapshot','$.proposedToolIds')
       FROM model_calls c JOIN conversations v ON v.id=c.conversation_id
       WHERE c.conversation_id=? AND v.scheduled_occurrence_id IS NULL`
	args := []any{id}
	if before != "" {
		query += ` AND c.rowid < (SELECT rowid FROM model_calls WHERE conversation_id=? AND id=?)`
		args = append(args, id, before)
	}
	rows, err := r.q.QueryContext(ctx, query+` ORDER BY c.rowid DESC LIMIT ?`, append(args, size+1)...)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(page.Items) == size {
			page.Next = page.Items[size-1].ID
			break
		}
		var key, status string
		var data []byte
		if err = rows.Scan(&key, &status, &data); err != nil {
			return page, err
		}
		var header storage.CallHeader
		if err = json.Unmarshal(data, &header); err != nil {
			return page, err
		}
		header.ID, header.Status = key, status
		page.Items = append(page.Items, header)
	}
	return page, rows.Err()
}

func (r *conversationRepo) Call(ctx context.Context, id, callID string) (storage.ModelCall, error) {
	row := r.q.QueryRowContext(ctx, `SELECT c.metadata,c.status,
      COALESCE((SELECT id FROM messages WHERE producing_run_id=c.run_id AND conversation_id=c.conversation_id AND role='assistant' LIMIT 1),'')
      FROM model_calls c JOIN conversations v ON v.id=c.conversation_id
      WHERE c.conversation_id=? AND c.id=? AND v.scheduled_occurrence_id IS NULL`, id, callID)
	return readCall(row)
}

type contextRow interface{ Scan(...any) error }

func readCall(row contextRow) (storage.ModelCall, error) {
	var call storage.ModelCall
	var data []byte
	var status, final string
	if err := row.Scan(&data, &status, &final); err != nil {
		return call, err
	}
	if err := json.Unmarshal(data, &call); err != nil {
		return call, err
	}
	call.Status, call.FinalMessageID = status, final
	return call, nil
}

func readPlan(row contextRow) (storage.TaskPlan, error) {
	var p storage.TaskPlan
	var data []byte
	if err := row.Scan(&p.Anchor, &p.Revision, &p.ParentAnchor, &p.ParentRevision, &p.Goal, &data); err != nil {
		return p, err
	}
	err := json.Unmarshal(data, &p.Steps)
	return p, err
}

func (r *conversationRepo) PlanVersion(ctx context.Context, id, anchor string, revision int64) (storage.TaskPlan, error) {
	return readPlan(r.q.QueryRowContext(ctx, `SELECT anchor,revision,parent_anchor,parent_revision,goal,steps FROM task_plans WHERE conversation_id=? AND anchor=? AND revision=?`, id, anchor, revision))
}

// Only the current revision of each branch anchor participates in selection.
func (r *conversationRepo) Plans(ctx context.Context, id string) ([]storage.TaskPlan, error) {
	rows, err := r.q.QueryContext(ctx, `SELECT p.anchor,p.revision,p.parent_anchor,p.parent_revision,p.goal,p.steps
        FROM task_plans p JOIN (
        SELECT conversation_id,anchor,MAX(revision) AS revision FROM task_plans WHERE conversation_id=? GROUP BY anchor
        ) USING(conversation_id,anchor,revision)`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var plans []storage.TaskPlan
	for rows.Next() {
		p, err := readPlan(rows)
		if err != nil {
			return nil, err
		}
		plans = append(plans, p)
	}
	return plans, rows.Err()
}

func (r *conversationRepo) SavePlan(ctx context.Context, id string, p storage.TaskPlan) error {
	data, err := json.Marshal(p.Steps)
	if err != nil {
		return err
	}
	_, err = r.q.ExecContext(ctx, `INSERT INTO task_plans(conversation_id,anchor,revision,parent_anchor,parent_revision,goal,steps)
        VALUES(?,?,?,?,?,?,?)`, id, p.Anchor, p.Revision, p.ParentAnchor, p.ParentRevision, p.Goal, data)
	return err
}

func (r *conversationRepo) MemorySources(ctx context.Context, id string) (map[string]bool, error) {
	// Never suggest notes from scheduled tasks or delegated instructions, even
	// when a user later regenerates a reply to that same input.
	rows, err := r.q.QueryContext(ctx, `SELECT r.input_message_id, d.message_id IS NOT NULL
		FROM runs r LEFT JOIN memory_decisions d ON d.message_id=r.input_message_id
		LEFT JOIN bot_delegations b ON b.child_run_id=r.id
		WHERE r.conversation_id=? GROUP BY r.input_message_id
		HAVING MAX(r.trigger!='interactive' OR b.child_run_id IS NOT NULL)=0 AND MAX(r.status='completed')=1`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var msg string
		var decided bool
		if err = rows.Scan(&msg, &decided); err != nil {
			return nil, err
		}
		seen[msg] = decided
	}
	return seen, rows.Err()
}

func (r *conversationRepo) DecideMemory(ctx context.Context, id, msg string) error {
	_, err := r.q.ExecContext(ctx, "INSERT INTO memory_decisions(conversation_id,message_id) VALUES(?,?)", id, msg)
	return err
}
