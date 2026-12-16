package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

type taskRepo struct{ q querier }

func (s *Store) Tasks() storage.TaskRepository    { return taskRepo{s.db} }
func (t *sqliteTx) Tasks() storage.TaskRepository { return taskRepo{t.tx} }

func requireTaskWrite(result sql.Result, err error) error {
	if err != nil {
		return wrapStorageErr("task.write_failed", err)
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return apperr.New(apperr.CodeRequestConflict, "task.changed")
	}
	return nil
}

func (r taskRepo) CreateAttempt(ctx context.Context, a storage.TaskAttempt) error {
	kind := a.Kind
	if a.Number == 1 {
		kind = "start"
		if err := requireTaskWrite(r.q.ExecContext(ctx, `INSERT INTO tasks(id,conversation_id,input_message_id,token_limit,created_at)
 SELECT ?,conversation_id,input_message_id,?,created_at FROM runs WHERE id=? AND conversation_id=? AND input_message_id=?`, a.TaskID, a.TokenLimit, a.RunID, a.ConversationID, a.InputMessageID)); err != nil {
			return err
		}
	} else if kind == "" || kind == "start" {
		kind = "resume"
	}
	return requireTaskWrite(r.q.ExecContext(ctx, `INSERT INTO task_runs(run_id,task_id,conversation_id,attempt_no,kind,plan_anchor,plan_revision,selection_revision,policy_version,targets)
 SELECT r.id,t.id,t.conversation_id,?,?,?,?,?,?,? FROM tasks t JOIN runs r ON r.conversation_id=t.conversation_id AND r.input_message_id=t.input_message_id
 JOIN messages m ON m.id=t.input_message_id AND m.role='user' JOIN conversations c ON c.id=t.conversation_id AND c.bot_id=r.bot_id
 WHERE t.id=? AND r.id=? AND r.trigger='interactive' AND r.status='queued'`, a.Number, kind, a.PlanAnchor, a.PlanRevision, a.SelectionRevision, a.PolicyVersion, a.Targets, a.TaskID, a.RunID))
}

func (r taskRepo) Attempt(ctx context.Context, conversation, task, run string) (storage.TaskAttempt, error) {
	var a storage.TaskAttempt
	err := r.q.QueryRowContext(ctx, `SELECT t.id,tr.run_id,t.conversation_id,t.input_message_id,tr.kind,t.token_limit,tr.attempt_no,tr.plan_anchor,tr.plan_revision,tr.selection_revision,tr.policy_version,tr.targets,tr.graph
 FROM tasks t JOIN task_runs tr ON t.id=tr.task_id WHERE t.conversation_id=? AND t.id=? AND (?='' OR tr.run_id=?) ORDER BY tr.attempt_no DESC LIMIT 1`, conversation, task, run, run).Scan(&a.TaskID, &a.RunID, &a.ConversationID, &a.InputMessageID, &a.Kind, &a.TokenLimit, &a.Number, &a.PlanAnchor, &a.PlanRevision, &a.SelectionRevision, &a.PolicyVersion, &a.Targets, &a.Graph)
	return a, err
}

func (r taskRepo) List(ctx context.Context, conversation, before string, limit int) ([]storage.TaskHeader, error) {
	rows, err := r.q.QueryContext(ctx, `WITH page AS (
 SELECT * FROM tasks WHERE conversation_id=? AND (?='' OR (created_at,id)<(SELECT created_at,id FROM tasks WHERE id=? AND conversation_id=?))
 ORDER BY created_at DESC,id DESC LIMIT ?)
 SELECT t.id,tr.run_id,t.input_message_id,p.goal,p.revision,tr.attempt_no,r.status,
 (SELECT count(*) FROM task_saved_steps WHERE run_id=r.id),
 (SELECT count(*) FROM json_each(p.steps) WHERE coalesce(json_extract(value,'$.done'),0)=0),
 (SELECT count(*) FROM task_unknown_calls WHERE task_id=t.id),
 coalesce((SELECT id FROM task_artifacts WHERE producer_run_id=r.id AND step_id=''),'')
 FROM page t JOIN task_runs tr ON tr.task_id=t.id AND tr.attempt_no=(SELECT max(attempt_no) FROM task_runs WHERE task_id=t.id)
 JOIN runs r ON r.id=tr.run_id JOIN task_plans p ON p.conversation_id=t.conversation_id AND p.anchor=tr.plan_anchor AND p.revision=tr.plan_revision
 ORDER BY t.created_at DESC,t.id DESC`, conversation, before, before, conversation, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []storage.TaskHeader{}
	for rows.Next() {
		var h storage.TaskHeader
		if err := rows.Scan(&h.TaskID, &h.RunID, &h.InputMessageID, &h.Goal, &h.PlanRevision, &h.AttemptNo, &h.Status, &h.Saved, &h.Total, &h.Uncertain, &h.ReportID); err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

func (r taskRepo) Steps(ctx context.Context, run string) ([]storage.TaskCheckpoint, error) {
	rows, err := r.q.QueryContext(ctx, `SELECT c.step_id,c.position,c.state,coalesce(c.branch_id,''),coalesce(c.model_call_id,''),coalesce(c.input_hash,''),coalesce(c.artifact_id,''),coalesce(
  (SELECT producer_run_id FROM task_saved_steps s WHERE s.run_id=c.run_id AND s.step_id=c.step_id),''),
 c.reserved_tokens,c.charged_tokens,coalesce(c.error_code,'')
 FROM task_checkpoints c
 WHERE c.run_id=? ORDER BY c.position`, run)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []storage.TaskCheckpoint{}
	for rows.Next() {
		var c storage.TaskCheckpoint
		if err := rows.Scan(&c.StepID, &c.Position, &c.State, &c.BranchID, &c.CallID, &c.InputHash, &c.ArtifactID, &c.ProducerRunID, &c.Reserved, &c.Charged, &c.ErrorCode); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (r taskRepo) Artifact(ctx context.Context, conversation, task, id string) (storage.TaskArtifact, error) {
	var a storage.TaskArtifact
	err := r.q.QueryRowContext(ctx, `SELECT a.id,a.step_id,a.producer_run_id,coalesce(a.body,''),coalesce(a.message_id,''),a.digest
 FROM task_artifacts a JOIN tasks t ON a.task_id=t.id WHERE t.conversation_id=? AND t.id=? AND a.id=?`, conversation, task, id).Scan(&a.ID, &a.StepID, &a.RunID, &a.Body, &a.MessageID, &a.Digest)
	return a, err
}

func (r taskRepo) SaveArtifact(ctx context.Context, task string, a storage.TaskArtifact) error {
	return requireTaskWrite(r.q.ExecContext(ctx, `INSERT INTO task_artifacts(id,task_id,producer_run_id,step_id,body,message_id,digest)
 SELECT ?,?,?,?,nullif(?,''),nullif(?,''),? WHERE ?='' OR EXISTS(SELECT 1 FROM messages WHERE id=? AND producing_run_id=? AND role='assistant')`,
		a.ID, task, a.RunID, a.StepID, a.Body, a.MessageID, a.Digest, a.MessageID, a.MessageID, a.RunID))
}

func (r taskRepo) BindGraph(ctx context.Context, a storage.TaskAttempt, steps []storage.TaskCheckpoint) error {
	if err := requireTaskWrite(r.q.ExecContext(ctx, `UPDATE task_runs SET graph=? WHERE run_id=? AND task_id=? AND graph IS NULL`, a.Graph, a.RunID, a.TaskID)); err != nil {
		return err
	}
	for _, c := range steps {
		if c.State != "pending" && c.State != "reused" {
			return apperr.New(apperr.CodeRequestConflict, "task.invalid_step")
		}
		if err := requireTaskWrite(r.q.ExecContext(ctx, `INSERT INTO task_checkpoints(task_id,run_id,step_id,position,state,input_hash,artifact_id)
 VALUES(?,?,?,?,?,nullif(?,''),nullif(?,''))`, a.TaskID, a.RunID, c.StepID, c.Position, c.State, c.InputHash, c.ArtifactID)); err != nil {
			return err
		}
	}
	return nil
}

func (r taskRepo) Request(ctx context.Context, run, step, branch string) error {
	return requireTaskWrite(r.q.ExecContext(ctx, `UPDATE task_checkpoints SET branch_id=? WHERE run_id=? AND step_id=? AND state='pending' AND branch_id IS NULL`, branch, run, step))
}

// Foreign keys alone cannot ensure a call belongs to the right step or
// that an earlier producer is still represented in the latest attempt.
// Check both directions before trusting aggregate charges and retry risks.
func (r taskRepo) HistoryConsistent(ctx context.Context, task, latest string) (bool, error) {
	var ok bool
	err := r.q.QueryRowContext(ctx, `SELECT NOT EXISTS (
 SELECT 1 FROM task_runs tr
 JOIN model_calls mc ON mc.run_id=tr.run_id
 LEFT JOIN task_checkpoints c ON c.model_call_id=mc.id
 WHERE tr.task_id=?1 AND (
   tr.graph IS NULL OR mc.conversation_id<>tr.conversation_id OR c.run_id IS NOT tr.run_id
   OR c.input_hash IS NULL OR mc.status='running'
   OR (c.state='succeeded' AND mc.status<>'completed')
   OR (mc.status='interrupted' AND c.state<>'uncertain')
   OR json_extract(mc.metadata,'$.kind') IS NOT 'plan_step'
   OR json_extract(mc.metadata,'$.step') IS NOT c.position
   OR json_extract(mc.metadata,'$.id') IS NOT mc.id
   OR json_extract(mc.metadata,'$.runId') IS NOT tr.run_id)
 UNION ALL
 SELECT 1 FROM task_checkpoints c
 LEFT JOIN model_calls mc ON mc.id=c.model_call_id
 WHERE c.task_id=?1 AND (c.state='dispatched' OR (c.model_call_id IS NOT NULL AND mc.run_id IS NOT c.run_id))
 UNION ALL
 SELECT 1 FROM task_artifacts a
 LEFT JOIN task_checkpoints origin ON origin.run_id=a.producer_run_id AND origin.step_id=a.step_id
 LEFT JOIN task_checkpoints current ON current.run_id=?2 AND current.step_id=a.step_id
 WHERE a.task_id=?1 AND a.step_id<>'' AND (
   origin.state IS NOT 'succeeded' OR origin.artifact_id IS NOT a.id
   OR (NOT EXISTS(SELECT 1 FROM task_runs tr WHERE tr.task_id=?1 AND tr.kind='replay')
       AND (current.artifact_id IS NOT a.id OR current.input_hash IS NOT origin.input_hash))
   OR (current.artifact_id=a.id AND current.input_hash IS NOT origin.input_hash))
)`, task, latest).Scan(&ok)
	return ok, err
}

func (r taskRepo) Spent(ctx context.Context, task string) (int, error) {
	var n int
	err := r.q.QueryRowContext(ctx, "SELECT coalesce(sum(charged_tokens),0) FROM task_checkpoints WHERE task_id=?", task).Scan(&n)
	return n, err
}

func (r taskRepo) Dispatch(ctx context.Context, run string, c storage.TaskCheckpoint) error {
	return requireTaskWrite(r.q.ExecContext(ctx, `UPDATE task_checkpoints SET state='dispatched',model_call_id=?,input_hash=?,reserved_tokens=?,charged_tokens=?
 WHERE run_id=? AND step_id=? AND state='pending' AND branch_id=? AND EXISTS(
 SELECT 1 FROM model_calls mc JOIN runs r ON r.id=mc.run_id WHERE mc.id=? AND mc.run_id=? AND mc.conversation_id=r.conversation_id AND r.status='running' AND mc.status='running')`,
		c.CallID, c.InputHash, c.Reserved, c.Reserved, run, c.StepID, c.BranchID, c.CallID, run))
}

func (r taskRepo) Finish(ctx context.Context, run string, c storage.TaskCheckpoint) error {
	from := "pending"
	if c.CallID != "" {
		from = "dispatched"
	}
	return requireTaskWrite(r.q.ExecContext(ctx, `UPDATE task_checkpoints SET state=?,artifact_id=nullif(?,''),charged_tokens=?,error_code=nullif(?,'')
 WHERE run_id=? AND step_id=? AND state=? AND coalesce(model_call_id,'')=? AND (?='' OR EXISTS(SELECT 1 FROM task_artifacts WHERE id=? AND producer_run_id=?))`,
		c.State, c.ArtifactID, c.Charged, c.ErrorCode, run, c.StepID, from, c.CallID, c.ArtifactID, c.ArtifactID, run))
}

func (r taskRepo) Reconcile(ctx context.Context, run string) error {
	if _, err := r.q.ExecContext(ctx, `UPDATE model_calls SET status='interrupted' WHERE run_id=? AND status='running'
 AND id IN (SELECT model_call_id FROM task_checkpoints WHERE run_id=? AND state='dispatched')`, run, run); err != nil {
		return err
	}
	_, err := r.q.ExecContext(ctx, `UPDATE task_checkpoints SET state='uncertain',error_code='RUN_INTERRUPTED' WHERE state='dispatched' AND run_id=?`, run)
	return err
}

// A copy keeps a separate provenance link. Reintroduced steps use fresh
// execution IDs, but their canonical IDs still match outstanding risks.
func (r taskRepo) RecordRestore(ctx context.Context, source storage.TaskAttempt, plan, original storage.TaskPlan) error {
	if err := requireTaskWrite(r.q.ExecContext(ctx, `INSERT INTO task_plan_restores(task_id,conversation_id,anchor,revision,source_run_id) VALUES(?,?,?,?,?)`,
		source.TaskID, source.ConversationID, plan.Anchor, plan.Revision, source.RunID)); err != nil {
		return err
	}
	if len(original.Steps) != len(plan.Steps) {
		return sql.ErrNoRows
	}
	for i, s := range plan.Steps {
		old := original.Steps[i].ID
		if s.ID == old {
			continue
		}
		if err := requireTaskWrite(r.q.ExecContext(ctx, `INSERT INTO task_step_origins(task_id,step_id,original_id)
 VALUES(?1,?2,coalesce((SELECT original_id FROM task_step_origins WHERE task_id=?1 AND step_id=?3),?3))`, source.TaskID, s.ID, old)); err != nil {
			return err
		}
	}
	return nil
}

// A later crash before redispatch must not hide an earlier unknown outcome.
func (r taskRepo) Risks(ctx context.Context, task string, steps []storage.PlanStep) ([]storage.TaskCheckpoint, error) {
	ids := make([]string, 0, len(steps))
	for _, step := range steps {
		if !step.Done {
			ids = append(ids, step.ID)
		}
	}
	encoded, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := r.q.QueryContext(ctx, `WITH history AS (
 SELECT h.*,
  max(CASE WHEN model_call_id IS NOT NULL THEN attempt_no ELSE 0 END) over(partition by origin) AS last_dispatch,
  max(attempt_no) over(partition by origin) AS latest
 FROM task_step_history h WHERE task_id=?1 AND (model_call_id IS NOT NULL OR state='cancelled'))
 SELECT s.value,h.state,coalesce(h.model_call_id,''),coalesce(h.error_code,'') FROM json_each(?2) s
 LEFT JOIN task_step_origins o ON o.task_id=?1 AND o.step_id=s.value
 JOIN history h ON h.origin=coalesce(o.original_id,s.value)
 WHERE (attempt_no=last_dispatch AND state='uncertain') OR (attempt_no=latest AND state='cancelled')
 ORDER BY h.position,h.attempt_no`, task, string(encoded))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []storage.TaskCheckpoint
	for rows.Next() {
		var c storage.TaskCheckpoint
		if err := rows.Scan(&c.StepID, &c.State, &c.CallID, &c.ErrorCode); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (r taskRepo) Neighbors(ctx context.Context, task string, n int) (string, string, error) {
	var prev, next string
	err := r.q.QueryRowContext(ctx, `SELECT coalesce((SELECT run_id FROM task_runs WHERE task_id=? AND attempt_no=?),''),coalesce((SELECT run_id FROM task_runs WHERE task_id=? AND attempt_no=?),'')`, task, n-1, task, n+1).Scan(&prev, &next)
	return prev, next, err
}

func (r taskRepo) Report(ctx context.Context, run string) (string, error) {
	var id string
	err := r.q.QueryRowContext(ctx, `SELECT coalesce((SELECT id FROM task_artifacts WHERE producer_run_id=? AND step_id=''),'')`, run).Scan(&id)
	return id, err
}
