package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

type TaskPage struct {
	Items []storage.TaskHeader `json:"items"`
	Next  string               `json:"next"`
}

type TaskStepDetail struct {
	UncertainCallID string                 `json:"uncertainCallId"`
	Checkpoint      storage.TaskCheckpoint `json:"checkpoint"`
	Text            string                 `json:"text"`
	ProviderID      string                 `json:"providerId"`
	ModelID         string                 `json:"modelId"`
	Needs           []int                  `json:"needs"`
}

type TaskDetail struct {
	ReportMessageID string            `json:"reportMessageId"`
	RunID           string            `json:"runId"`
	AttemptNo       int               `json:"attemptNo"`
	Kind            string            `json:"kind"`
	PlanAnchor      string            `json:"planAnchor"`
	PlanRevision    int64             `json:"planRevision"`
	PlanGoal        string            `json:"planGoal"`
	Previous        string            `json:"previous"`
	Next            string            `json:"next"`
	Status          storage.RunStatus `json:"status"`
	ErrorCode       string            `json:"errorCode"`
	LastSeq         int64             `json:"lastSeq"`
	ReportID        string            `json:"reportId"`
	Steps           []TaskStepDetail  `json:"steps"`
	TokenLimit      int               `json:"tokenLimit"`
	Spent           int               `json:"spent"`
}

type ArtifactPage struct {
	Text          string `json:"text"`
	ProducerRunID string `json:"producerRunId"`
	StepID        string `json:"stepId"`
	Next          int    `json:"next"`
}

func taskError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return taskChanged()
	}
	if e, ok := errors.AsType[*apperr.Error](err); ok {
		return e
	}
	return apperr.New(apperr.CodeStorageUnavailable, "task.unavailable")
}

func (m *Manager) ListTasks(ctx context.Context, conversation, before string, limit int) (TaskPage, error) {
	return taskPage(ctx, m.store.Tasks(), conversation, before, limit)
}

func taskPage(ctx context.Context, tasks storage.TaskRepository, conversation, before string, limit int) (TaskPage, error) {
	if !validText(conversation, 256) || len(before) > 256 || limit < 0 || limit > 50 {
		return TaskPage{}, taskChanged()
	}
	if limit == 0 {
		limit = 20
	}
	rows, err := tasks.List(ctx, conversation, before, limit+1)
	if err != nil {
		return TaskPage{}, taskError(err)
	}
	page := TaskPage{Items: rows}
	if len(rows) > limit {
		page.Items = rows[:limit]
		page.Next = rows[limit-1].TaskID
	}
	return page, nil
}

func loadPinnedPlan(ctx context.Context, tx storage.Tx, a storage.TaskAttempt) (*workPlan, error) {
	plan, err := tx.Conversations().PlanVersion(ctx, a.ConversationID, a.PlanAnchor, a.PlanRevision)
	if err != nil {
		return nil, err
	}
	if a.PolicyVersion != taskPolicyVersion || normalizePlan(&plan) != nil {
		return nil, taskChanged()
	}
	var targets []taskTarget
	if json.Unmarshal(a.Targets, &targets) != nil || len(targets) < 1 || len(targets) > 2 {
		return nil, taskChanged()
	}
	p := &workPlan{plan: plan, task: &planExecution{attempt: a, targets: targets}, WorkOptions: WorkOptions{Mode: "plan", PlanRevision: a.PlanRevision, PlanAnchor: a.PlanAnchor}}
	for _, target := range targets {
		p.Targets = append(p.Targets, target.Target)
	}
	return p, nil
}

func (p *workPlan) details(waves [][]workJob, rows []storage.TaskCheckpoint) ([]TaskStepDetail, error) {
	if len(waves) > 0 && !p.validate(waves) {
		return nil, taskChanged()
	}
	jobs := map[int]workJob{}
	for _, wave := range waves {
		for _, j := range wave {
			jobs[j.Step] = j
		}
	}
	expected := p.pendingSteps()
	if len(rows) == 0 && len(p.task.attempt.Graph) == 0 {
		rows = expected
	}
	if len(rows) != len(expected) {
		return nil, taskChanged()
	}
	out := make([]TaskStepDetail, 0, len(rows))
	for i, c := range rows {
		if c.Position != expected[i].Position || c.StepID != expected[i].StepID {
			return nil, taskChanged()
		}
		c.InputHash = ""
		d := TaskStepDetail{Checkpoint: c, Text: p.plan.Steps[c.Position-1].Text, Needs: []int{}}
		if job, ok := jobs[c.Position]; ok {
			target := p.Targets[job.Target]
			d.ProviderID, d.ModelID = target.ProviderID, target.ModelID
			d.Needs = append(d.Needs, job.Needs...)
		}
		out = append(out, d)
	}
	return out, nil
}

type taskAttemptData struct {
	attempt storage.TaskAttempt
	run     storage.Run
	plan    *workPlan
	waves   [][]workJob
	details []TaskStepDetail
}

func readTaskAttempt(ctx context.Context, tx storage.Tx, conversation, task, run string) (*taskAttemptData, error) {
	a, err := tx.Tasks().Attempt(ctx, conversation, task, run)
	if err != nil {
		return nil, err
	}
	r, err := tx.Runs().Get(ctx, a.RunID)
	if err != nil {
		return nil, err
	}
	if r.Trigger != storage.TriggerInteractive || r.ConversationID != conversation || r.InputMessageID != a.InputMessageID {
		return nil, taskChanged()
	}
	p, err := loadPinnedPlan(ctx, tx, a)
	if err != nil {
		return nil, err
	}
	var waves [][]workJob
	if len(a.Graph) > 0 && (json.Unmarshal(a.Graph, &waves) != nil || len(waves) == 0) {
		return nil, taskChanged()
	}
	rows, err := tx.Tasks().Steps(ctx, a.RunID)
	if err != nil {
		return nil, err
	}
	details, err := p.details(waves, rows)
	if err != nil {
		return nil, err
	}
	// Both history and trace must agree with the list when a producer
	// cannot be verified. Do not change the durable checkpoint or charge.
	for i := range details {
		c := &details[i].Checkpoint
		if (c.State == "succeeded" || c.State == "reused") && c.ProducerRunID == "" {
			c.State, c.ArtifactID = "unavailable", ""
		}
	}
	return &taskAttemptData{a, r, p, waves, details}, nil
}

func (m *Manager) GetTask(ctx context.Context, conversation, task, run string) (TaskDetail, error) {
	var d TaskDetail
	if !validText(conversation, 256) || !validText(task, 256) || len(run) > 256 {
		return d, taskChanged()
	}
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		return readTaskDetail(ctx, tx, conversation, task, run, &d)
	})
	if err != nil {
		return TaskDetail{}, taskError(err)
	}
	return d, nil
}

func readTaskDetail(ctx context.Context, tx storage.Tx, conversation, task, run string, d *TaskDetail) error {
	loaded, err := readTaskAttempt(ctx, tx, conversation, task, run)
	if err != nil {
		return err
	}
	a, r, p := loaded.attempt, loaded.run, loaded.plan
	d.Steps = loaded.details
	d.RunID, d.AttemptNo, d.Kind, d.Status, d.LastSeq, d.TokenLimit = a.RunID, a.Number, a.Kind, r.Status, r.LastSeq, a.TokenLimit
	d.PlanAnchor, d.PlanRevision, d.PlanGoal = a.PlanAnchor, a.PlanRevision, p.plan.Goal
	if r.ErrorCode != nil {
		d.ErrorCode = string(*r.ErrorCode)
	}
	d.Previous, d.Next, err = tx.Tasks().Neighbors(ctx, task, a.Number)
	if err != nil {
		return err
	}
	d.ReportID, err = tx.Tasks().Report(ctx, a.RunID)
	if err != nil {
		return err
	}
	if d.ReportID != "" {
		report, err := tx.Tasks().Artifact(ctx, conversation, task, d.ReportID)
		if err != nil {
			return err
		}
		d.ReportMessageID = report.MessageID
	}
	d.Spent, err = tx.Tasks().Spent(ctx, task)
	return err
}

type TaskHistoryQuery struct {
	ConversationID string `json:"conversationId"`
	Before         string `json:"before,omitempty"`
	Limit          int    `json:"limit,omitempty"`
	TaskID         string `json:"taskId,omitempty"`
	RunID          string `json:"runId,omitempty"`
}

type TaskHistory struct {
	Page       TaskPage    `json:"page"`
	SelectedID string      `json:"selectedId"`
	Detail     *TaskDetail `json:"detail,omitempty"`
}

// History reads the page and the selected attempt in one snapshot. If a new
// task moves the selection off this page, never apply its run to another task.
func (m *Manager) History(ctx context.Context, in TaskHistoryQuery) (TaskHistory, error) {
	if len(in.TaskID) > 256 || len(in.RunID) > 256 || (in.RunID != "" && in.TaskID == "") {
		return TaskHistory{}, taskChanged()
	}
	var out TaskHistory
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		page, err := taskPage(ctx, tx.Tasks(), in.ConversationID, in.Before, in.Limit)
		if err != nil {
			return err
		}
		out.Page = page
		selected := -1
		for i, row := range page.Items {
			if row.TaskID == in.TaskID {
				selected = i
				break
			}
		}
		if selected < 0 {
			if in.RunID != "" {
				return taskChanged()
			}
			if len(page.Items) == 0 {
				return nil
			}
			selected = 0
		}
		header := page.Items[selected]
		run := in.RunID
		if run == "" {
			run = header.RunID
		}
		out.SelectedID = header.TaskID
		out.Detail = &TaskDetail{}
		return readTaskDetail(ctx, tx, in.ConversationID, header.TaskID, run, out.Detail)
	})
	if err != nil {
		return TaskHistory{}, taskError(err)
	}
	return out, nil
}

func verifiedArtifact(ctx context.Context, tx storage.Tx, conversation, task, id string) (storage.TaskArtifact, error) {
	a, err := tx.Tasks().Artifact(ctx, conversation, task, id)
	if err != nil {
		return a, err
	}
	if a.MessageID != "" {
		msg, err := tx.Messages().Get(ctx, a.MessageID)
		if err != nil {
			return a, err
		}
		if msg.ConversationID != conversation || msg.ProducingRunID == nil || *msg.ProducingRunID != a.RunID || msg.Role != storage.RoleAssistant || msg.CompletionState != storage.CompletionComplete {
			return a, taskChanged()
		}
		a.Body = joinTextParts(msg.Parts)
	}
	if !utf8.ValidString(a.Body) || a.Body == "" || taskDigest(a.Body) != a.Digest {
		return a, taskChanged()
	}
	return a, nil
}

func (m *Manager) ReadTaskArtifact(ctx context.Context, conversation, task, id string, offset, limit int) (ArtifactPage, error) {
	if !validText(conversation, 256) || !validText(task, 256) || !validText(id, 256) || offset < 0 || limit < 0 || limit > 64<<10 {
		return ArtifactPage{}, taskChanged()
	}
	if limit == 0 {
		limit = 32 << 10
	}
	var page ArtifactPage
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		a, err := verifiedArtifact(ctx, tx, conversation, task, id)
		if err != nil {
			return err
		}
		if offset >= len(a.Body) || !utf8.RuneStart(a.Body[offset]) {
			return taskChanged()
		}
		end := min(offset+limit, len(a.Body))
		for end < len(a.Body) && end > offset && !utf8.RuneStart(a.Body[end]) {
			end--
		}
		if end == offset {
			return taskChanged()
		}
		page = ArtifactPage{Text: a.Body[offset:end], ProducerRunID: a.RunID, StepID: a.StepID}
		if end < len(a.Body) {
			page.Next = end
		}
		return nil
	})
	return page, taskError(err)
}
