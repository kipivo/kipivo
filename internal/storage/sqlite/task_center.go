package sqlite

import (
	"context"
	"strings"

	"kipivo.local/kipivo/internal/storage"
)

// UTC RFC3339Nano omits trailing fractional zeroes. Removing the final Z
// restores lexical time ordering (including exact seconds) without rounding.
// Use only indexed metadata and the small plan, never messages or artifacts.
func (r taskRepo) Workspace(ctx context.Context, f storage.WorkspaceTaskQuery, beforeTime, beforeID string) ([]storage.WorkspaceTask, error) {
	where := []string{"r.trigger='interactive'"}
	args := []any{}
	add := func(clause string, values ...any) {
		where = append(where, clause)
		args = append(args, values...)
	}
	if f.BotID != "" {
		add("c.bot_id=?", f.BotID)
	}
	if f.ConversationID != "" {
		add("t.conversation_id=?", f.ConversationID)
	}
	if f.From != "" {
		add("rtrim(t.created_at,'Z')>=rtrim(?,'Z')", f.From)
	}
	if f.Until != "" {
		add("rtrim(t.created_at,'Z')<rtrim(?,'Z')", f.Until)
	}
	if beforeID != "" {
		add("(rtrim(t.created_at,'Z'),t.id)<(rtrim(?,'Z'),?)", beforeTime, beforeID)
	}
	category := ""
	if f.State != "" {
		category = "WHERE category=?"
		args = append(args, f.State)
	}
	args = append(args, f.Limit+1)

	rows, err := r.q.QueryContext(ctx, `SELECT *, CASE WHEN status IN ('queued','running','waiting_approval') THEN 'active'
  WHEN status='completed' AND report_id<>'' AND saved_steps=total_steps AND total_steps>0 THEN 'finished' ELSE 'review' END AS category
 FROM (SELECT t.id AS task_id,tr.run_id,t.input_message_id,substr(p.goal,1,200),p.revision,tr.attempt_no,r.status,
 (SELECT count(*) FROM task_saved_steps WHERE run_id=r.id) AS saved_steps,
 (SELECT count(*) FROM json_each(CAST(p.steps AS TEXT)) WHERE coalesce(json_extract(value,'$.done'),0)=0) AS total_steps,
 (SELECT count(*) FROM task_unknown_calls WHERE task_id=t.id),
 coalesce(a.id,'') AS report_id,coalesce(a.message_id,''),t.conversation_id,c.bot_id,substr(b.name,1,100),substr(c.title,1,150),tr.kind,
 t.created_at,c.selection_revision,
 (SELECT coalesce(sum(charged_tokens),0) FROM task_checkpoints WHERE task_id=t.id),t.token_limit
 FROM tasks t JOIN conversations c ON c.id=t.conversation_id JOIN bots b ON b.id=c.bot_id
 JOIN task_runs tr ON tr.task_id=t.id AND tr.attempt_no=(SELECT max(attempt_no) FROM task_runs WHERE task_id=t.id)
 JOIN runs r ON r.id=tr.run_id AND r.conversation_id=t.conversation_id AND r.input_message_id=t.input_message_id
 JOIN task_plans p ON p.conversation_id=t.conversation_id AND p.anchor=tr.plan_anchor AND p.revision=tr.plan_revision
 LEFT JOIN task_artifacts a ON a.producer_run_id=r.id AND a.step_id='' AND a.task_id=t.id
 WHERE `+strings.Join(where, " AND ")+` ) `+category+` ORDER BY rtrim(created_at,'Z') DESC,task_id DESC LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []storage.WorkspaceTask{}
	for rows.Next() {
		var v storage.WorkspaceTask
		h := &v.Task
		if err := rows.Scan(&h.TaskID, &h.RunID, &h.InputMessageID, &h.Goal, &h.PlanRevision, &h.AttemptNo, &h.Status, &h.Saved, &h.Total, &h.Uncertain, &h.ReportID, &v.ReportMessageID,
			&v.ConversationID, &v.BotID, &v.BotName, &v.Title, &v.Kind, &v.CreatedAt, &v.SelectionRevision, &v.Spent, &v.TokenLimit, &v.State); err != nil {
			return nil, err
		}
		items = append(items, v)
	}
	return items, rows.Err()
}

// Only the local branch identifier already bound to this attempt may leave
// storage. Never copy arbitrary event payloads, text deltas or error details.
func (r taskRepo) Trace(ctx context.Context, run string, after, through int64) ([]storage.TaskTraceEvent, error) {
	rows, err := r.q.QueryContext(ctx, `WITH events AS (
  SELECT seq,kind,created_at,
   CASE WHEN kind IN ('tool.requested','tool.finished','approval.required','run.usage')
         AND json_valid(CAST(payload AS TEXT)) THEN CAST(payload AS TEXT) ELSE '{}' END AS data
   FROM run_events WHERE run_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT 64)
 SELECT e.seq,e.kind,e.created_at,coalesce(c.branch_id,''),coalesce(c.position,0),
 CASE WHEN json_extract(e.data,'$.status') IN ('completed','failed','cancelled','blocked','approved','denied')
 THEN json_extract(e.data,'$.status') ELSE '' END
 FROM events e LEFT JOIN task_checkpoints c ON c.run_id=? AND
  ((e.kind='run.usage' AND c.position=json_extract(e.data,'$.step')) OR
   (e.kind<>'run.usage' AND c.branch_id=json_extract(e.data,'$.callId'))) ORDER BY e.seq`, run, after, through, run)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []storage.TaskTraceEvent{}
	for rows.Next() {
		var e storage.TaskTraceEvent
		if err := rows.Scan(&e.Seq, &e.Kind, &e.CreatedAt, &e.BranchID, &e.Step, &e.Outcome); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (r taskRepo) RunAt(ctx context.Context, conversation, task string, number int) (string, error) {
	var id string
	err := r.q.QueryRowContext(ctx, "SELECT run_id FROM task_runs WHERE conversation_id=? AND task_id=? AND attempt_no=?", conversation, task, number).Scan(&id)
	return id, err
}
