package agent

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"kipivo.local/kipivo/internal/storage"
)

// An inspection contains no message bodies, stored instructions, model
// snapshots or raw events. Artifact and plan reads remain separately scoped.
type TaskStepView struct {
	Checkpoint   storage.TaskCheckpoint `json:"checkpoint"`
	Wave         int                    `json:"wave"`
	Dependencies []string               `json:"dependencies"`
	Needs        []int                  `json:"needs"`
	ProviderID   string                 `json:"providerId"`
	ModelID      string                 `json:"modelId"`
	CallStatus   string                 `json:"callStatus"`
	StartedAt    string                 `json:"startedAt"`
	DurationMS   int64                  `json:"durationMs"`
	InputTokens  *int                   `json:"inputTokens,omitempty"`
	OutputTokens *int                   `json:"outputTokens,omitempty"`
	Estimated    bool                   `json:"estimated"`
}

type AttemptUsage struct {
	Calls          int `json:"calls"`
	ReportedInput  int `json:"reportedInput"`
	ReportedOutput int `json:"reportedOutput"`
	Unmeasured     int `json:"unmeasured"`
	Retained       int `json:"retained"`
	Charged        int `json:"charged"`
}

type TaskRunView struct {
	RunID        string            `json:"runId"`
	AttemptNo    int               `json:"attemptNo"`
	Kind         string            `json:"kind"`
	Status       storage.RunStatus `json:"status"`
	PlanRevision int64             `json:"planRevision"`
	PlanAnchor   string            `json:"planAnchor"`
	Previous     string            `json:"previous"`
	Next         string            `json:"next"`
	LastSeq      int64             `json:"lastSeq"`
	ReportID     string            `json:"reportId"`
	ElapsedMS    int64             `json:"elapsedMs"`
	Usage        AttemptUsage      `json:"usage"`
	Steps        []TaskStepView    `json:"steps"`
}

type TaskDifference struct {
	StepID  string   `json:"stepId"`
	Changes []string `json:"changes"`
}

type TaskComparison struct {
	Before      TaskRunView      `json:"before"`
	After       TaskRunView      `json:"after"`
	Differences []TaskDifference `json:"differences"`
	Spent       int              `json:"spent"`
	TokenLimit  int              `json:"tokenLimit"`
}

func (s *TaskStepView) addCall(ctx context.Context, tx storage.Tx, a storage.TaskAttempt, usage *AttemptUsage) error {
	c := &s.Checkpoint
	usage.Charged += c.Charged
	if c.CallID == "" {
		return nil
	}
	usage.Calls++
	call, err := tx.Conversations().Call(ctx, a.ConversationID, c.CallID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err != nil || call.ID != c.CallID || call.ConversationID != a.ConversationID || call.RunID != a.RunID || call.Kind != "plan_step" || call.Step != c.Position || call.ProviderID != s.ProviderID || call.ModelID != s.ModelID {
		c.State, c.ArtifactID, c.ProducerRunID = "unavailable", "", ""
		s.CallStatus = "unavailable"
		usage.Unmeasured++
		return nil
	}
	s.CallStatus = call.Status
	if !call.CreatedAt.IsZero() {
		s.StartedAt = call.CreatedAt.UTC().Format(time.RFC3339Nano)
	}
	if call.Status != "running" && call.Status != "interrupted" && call.DurationMS >= 0 {
		s.DurationMS = call.DurationMS
	}
	s.InputTokens, s.OutputTokens, s.Estimated = call.InputTokens, call.OutputTokens, call.Estimated
	if !call.Estimated && call.InputTokens != nil && *call.InputTokens >= 0 {
		usage.ReportedInput += *call.InputTokens
	}
	if !call.Estimated && call.OutputTokens != nil && *call.OutputTokens >= 0 {
		usage.ReportedOutput += *call.OutputTokens
	}
	if call.Estimated || call.InputTokens == nil || call.OutputTokens == nil || *call.InputTokens < 0 || *call.OutputTokens < 0 {
		usage.Unmeasured++
		if c.Charged == c.Reserved {
			usage.Retained += c.Charged
		}
	}
	return nil
}

func (data *taskAttemptData) inspect(ctx context.Context, tx storage.Tx) (TaskRunView, error) {
	a, r := data.attempt, data.run
	v := TaskRunView{RunID: a.RunID, AttemptNo: a.Number, Kind: a.Kind, Status: r.Status, PlanAnchor: a.PlanAnchor, PlanRevision: a.PlanRevision, LastSeq: r.LastSeq, ElapsedMS: -1, Steps: []TaskStepView{}}
	if r.StartedAt != nil && r.FinishedAt != nil && !r.FinishedAt.Before(*r.StartedAt) {
		v.ElapsedMS = r.FinishedAt.Sub(*r.StartedAt).Milliseconds()
	}
	var err error
	v.Previous, v.Next, err = tx.Tasks().Neighbors(ctx, a.TaskID, a.Number)
	if err != nil {
		return v, err
	}
	v.ReportID, err = tx.Tasks().Report(ctx, a.RunID)
	if err != nil {
		return v, err
	}
	byStep := map[int]TaskStepDetail{}
	for _, d := range data.details {
		byStep[d.Checkpoint.Position] = d
	}
	waves := map[int]int{}
	for i, wave := range data.waves {
		for _, j := range wave {
			waves[j.Step] = i + 1
		}
	}
	ids := map[string]bool{}
	for i, step := range data.plan.plan.Steps {
		if step.ID == "" || ids[step.ID] {
			return v, taskChanged()
		}
		ids[step.ID] = true
		s := TaskStepView{Wave: waves[i+1], DurationMS: -1, Dependencies: []string{}, Needs: []int{}}
		for _, pos := range step.DependsOn {
			s.Dependencies = append(s.Dependencies, data.plan.plan.Steps[pos-1].ID)
		}
		if step.Done {
			s.Checkpoint = storage.TaskCheckpoint{StepID: step.ID, Position: i + 1, State: "skipped"}
		} else {
			d := byStep[i+1]
			s.Checkpoint, s.ProviderID, s.ModelID = d.Checkpoint, d.ProviderID, d.ModelID
			s.Needs = append(s.Needs, d.Needs...)
			c := &s.Checkpoint
			if c.State == "pending" && r.Status.IsTerminal() {
				c.State = "interrupted"
			}
			if err := s.addCall(ctx, tx, a, &v.Usage); err != nil {
				return v, err
			}
		}
		v.Steps = append(v.Steps, s)
	}
	return v, nil
}

type TaskInspection struct {
	View  TaskRunView   `json:"view"`
	Trace TaskTracePage `json:"trace"`
}

// InspectTask reads only the checkpoint evidence for non-UI consumers.
func (m *Manager) InspectTask(ctx context.Context, conversation, task, run string) (TaskRunView, error) {
	out, err := m.inspectTask(ctx, conversation, task, run, false)
	return out.View, err
}

// InspectTaskWithTrace pins the first event page to the same attempt and
// cursor as the step evidence. Later pages keep this upper bound.
func (m *Manager) InspectTaskWithTrace(ctx context.Context, conversation, task, run string) (TaskInspection, error) {
	return m.inspectTask(ctx, conversation, task, run, true)
}

func (m *Manager) inspectTask(ctx context.Context, conversation, task, run string, trace bool) (TaskInspection, error) {
	var out TaskInspection
	if !validAttemptIDs(conversation, task, run) {
		return out, taskChanged()
	}
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		data, err := readTaskAttempt(ctx, tx, conversation, task, run)
		if err != nil {
			return err
		}
		out.View, err = data.inspect(ctx, tx)
		if err != nil || !trace {
			return err
		}
		return readTrace(ctx, tx, data.attempt, data.run, 0, out.View.LastSeq, &out.Trace)
	})
	if err != nil {
		return TaskInspection{}, taskError(err)
	}
	return out, nil
}

// A pair of zeroes means the two most recent terminal attempts. Resolve both
// numbers and their evidence under one snapshot, even during a new admission.
func (m *Manager) CompareTaskAttempts(ctx context.Context, conversation, task string, before, after int) (TaskComparison, error) {
	var out TaskComparison
	if !validText(conversation, 256) || !validText(task, 256) || before < 0 || after < 0 || ((before == 0) != (after == 0)) || before > 0 && before == after {
		return out, taskChanged()
	}
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		latest, err := tx.Tasks().Attempt(ctx, conversation, task, "")
		if err != nil {
			return err
		}
		if after == 0 {
			run, err := tx.Runs().Get(ctx, latest.RunID)
			if err != nil {
				return err
			}
			after = latest.Number
			if !run.Status.IsTerminal() {
				after--
			}
			before = after - 1
		}
		if before < 1 || after < 1 || before > latest.Number || after > latest.Number {
			return taskChanged()
		}
		read := func(number int, dest *TaskRunView) (storage.TaskPlan, error) {
			var plan storage.TaskPlan
			run, err := tx.Tasks().RunAt(ctx, conversation, task, number)
			if err != nil {
				return plan, err
			}
			data, err := readTaskAttempt(ctx, tx, conversation, task, run)
			if err != nil {
				return plan, err
			}
			if !data.run.Status.IsTerminal() || data.attempt.Number != number {
				return plan, taskChanged()
			}
			*dest, err = data.inspect(ctx, tx)
			return data.plan.plan, err
		}
		left, err := read(before, &out.Before)
		if err != nil {
			return err
		}
		right, err := read(after, &out.After)
		if err != nil {
			return err
		}
		out.Differences = compareSteps(out.Before, out.After, left, right)
		out.TokenLimit = latest.TokenLimit
		out.Spent, err = tx.Tasks().Spent(ctx, task)
		return err
	})
	if err != nil {
		return TaskComparison{}, taskError(err)
	}
	return out, nil
}

func compareSteps(before, after TaskRunView, left, right storage.TaskPlan) []TaskDifference {
	a, b := map[string]TaskStepView{}, map[string]TaskStepView{}
	var ids []string
	for _, s := range after.Steps {
		id := s.Checkpoint.StepID
		b[id] = s
		ids = append(ids, id)
	}
	for _, s := range before.Steps {
		id := s.Checkpoint.StepID
		a[id] = s
		if _, ok := b[id]; !ok {
			ids = append(ids, id)
		}
	}
	out := make([]TaskDifference, 0, len(ids))
	for _, id := range ids {
		old, hasOld := a[id]
		next, hasNew := b[id]
		changes := []string{}
		switch {
		case !hasOld:
			changes = append(changes, "inserted")
		case !hasNew:
			changes = append(changes, "removed")
		default:
			i, j := old.Checkpoint.Position-1, next.Checkpoint.Position-1
			if i != j {
				changes = append(changes, "moved")
			}
			if left.Steps[i].Text != right.Steps[j].Text {
				changes = append(changes, "edited")
			}
			if left.Steps[i].Done != right.Steps[j].Done {
				changes = append(changes, "completion")
			}
			// Stable edges can keep their IDs while an edit renumbers a
			// dependency or a manual check removes it from the actual prompt.
			if !slices.Equal(old.Dependencies, next.Dependencies) ||
				(old.Wave > 0 && next.Wave > 0 && !slices.Equal(old.Needs, next.Needs)) {
				changes = append(changes, "dependencies")
			}
			if old.Wave > 0 && next.Wave > 0 {
				if old.ProviderID != next.ProviderID {
					changes = append(changes, "provider")
				}
				if old.ModelID != next.ModelID {
					changes = append(changes, "model")
				}
			}
		}
		if hasNew {
			c := next.Checkpoint
			if c.State == "reused" {
				changes = append(changes, "reused")
			}
			if c.CallID != "" {
				changes = append(changes, "called")
			}
			if c.State == "failed" || c.State == "uncertain" || c.State == "unavailable" || c.State == "blocked" {
				changes = append(changes, c.State)
			}
		}
		out = append(out, TaskDifference{StepID: id, Changes: changes})
	}
	return out
}
