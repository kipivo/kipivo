package agent

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

const taskPolicyVersion = 1

type taskTarget struct {
	Target      WorkTarget
	Model       provider.ModelSpec
	Destination string
}

// Older tasks pinned the previous fallback. Keep its exact request cap and
// input hash on resume/replay. A saved setting has a different revision and
// destination, so changing one still requires a new task.
func (t taskTarget) acceptsModel(live provider.ModelSpec) bool {
	if live.Capabilities.MaxOutputTokens == 0 && t.Model.Capabilities.MaxOutputTokens == 4096 &&
		(live.CapabilityRevision == "text-fallback" || live.CapabilityRevision == "catalog-tools") {
		live.Capabilities.MaxOutputTokens = 4096
	}
	return t.Model == live
}

func (t taskTarget) matches(live taskTarget) bool {
	return t.Target == live.Target && t.Destination == live.Destination && t.acceptsModel(live.Model)
}

type planExecution struct {
	attempt   storage.TaskAttempt
	targets   []taskTarget
	adapters  []provider.Adapter
	spent     int
	inherited []storage.TaskCheckpoint
	answers   map[int]workAnswer
}

func taskDigest(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func taskChanged() error { return apperr.New(apperr.CodeContextChanged, "task.source_changed") }

type savedDestination interface {
	MatchesDestination(storage.ProviderRecord) bool
}

// Read settings through the caller's transaction during admission and dispatch.
func destinationDigest(ctx context.Context, repo storage.ProviderRepository, t WorkTarget, a provider.Adapter) (string, error) {
	rec, err := repo.Get(ctx, t.ProviderID)
	bound, configured := a.(savedDestination)
	if errors.Is(err, sql.ErrNoRows) {
		if configured {
			return "", taskChanged()
		}
		// The bundled fixture and in-process test adapters have no saved credentials.
		return taskDigest("local:" + t.ProviderID), nil
	}
	if err != nil {
		return "", err
	}
	if !configured || !bound.MatchesDestination(rec) {
		return "", taskChanged()
	}
	settings, err := repo.ModelSettings(ctx, t.ProviderID, t.ModelID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	advertised := false
	if errors.Is(err, sql.ErrNoRows) {
		advertised, err = repo.AdvertisesTools(ctx, t.ProviderID, t.ModelID)
		if err != nil {
			return "", err
		}
	}
	data, err := json.Marshal([]any{rec.ID, rec.Endpoint, rec.CredentialRef, rec.CreatedAt, settings, advertised})
	if err != nil {
		return "", err
	}
	return taskDigest(string(data)), nil
}

func (m *Manager) resolveTaskTargets(ctx context.Context, targets []WorkTarget) (*planExecution, error) {
	p := &planExecution{}
	for _, t := range targets {
		a, ok := m.getAdapter(t.ProviderID)
		if !ok {
			return nil, apperr.New(apperr.CodeProviderUnavailable, "provider.not_configured")
		}
		identity, err := destinationDigest(ctx, m.store.Providers(), t, a)
		if err != nil {
			return nil, err
		}
		spec, err := a.ResolveModel(ctx, t.ModelID)
		if err != nil {
			return nil, err
		}
		if spec.ProviderID != t.ProviderID || spec.ModelID != t.ModelID || outputReserve(spec.Capabilities) <= 0 {
			return nil, taskChanged()
		}
		p.targets = append(p.targets, taskTarget{t, spec, identity})
		p.adapters = append(p.adapters, a)
	}
	return p, nil
}
func (p *planExecution) checkTarget(ctx context.Context, tx storage.Tx, i int) error {
	target := p.targets[i]
	id, err := destinationDigest(ctx, tx.Providers(), target.Target, p.adapters[i])
	if err != nil {
		return err
	}
	if id != target.Destination {
		return taskChanged()
	}
	return nil
}

func (a *runAdmitter) persistTask(ctx context.Context, tx storage.Tx, revision int64) error {
	p := a.task
	for i := range p.targets {
		if err := p.checkTarget(ctx, tx, i); err != nil {
			return err
		}
	}
	if p.attempt.TaskID == "" {
		targets, err := json.Marshal(p.targets)
		if err != nil {
			return err
		}
		p.attempt = storage.TaskAttempt{TaskID: "task_" + uuid.NewString(), Number: 1, ConversationID: a.runRecord.ConversationID,
			InputMessageID: a.runRecord.InputMessageID, PlanAnchor: a.work.PlanAnchor, PlanRevision: a.work.PlanRevision,
			PolicyVersion: taskPolicyVersion, TokenLimit: a.in.TokenLimit, Targets: targets}
	}
	p.attempt.RunID = a.runID
	p.attempt.SelectionRevision = revision
	a.work.task = p
	if err := tx.Tasks().CreateAttempt(ctx, p.attempt); err != nil {
		return err
	}
	if len(p.attempt.Graph) > 0 {
		return tx.Tasks().BindGraph(ctx, p.attempt, p.inherited)
	}
	return nil
}

// Store the validated topology and the digest of each worker instruction.
// Every attempt must run the same policy, even if all remaining jobs are leaves.
func encodeTaskGraph(waves [][]workJob) ([]byte, error) {
	graph := make([][]workJob, len(waves))
	for i, wave := range waves {
		for _, j := range wave {
			j.Instructions = taskDigest(j.Instructions)
			graph[i] = append(graph[i], j)
		}
	}
	return json.Marshal(graph)
}

func (p *workPlan) pendingSteps() []storage.TaskCheckpoint {
	var steps []storage.TaskCheckpoint
	for i, s := range p.plan.Steps {
		if !s.Done {
			steps = append(steps, storage.TaskCheckpoint{StepID: s.ID, Position: i + 1, State: "pending"})
		}
	}
	return steps
}

func (m *Manager) bindTaskGraph(ctx context.Context, p *workPlan, waves [][]workJob) error {
	graph, err := encodeTaskGraph(waves)
	if err != nil {
		return err
	}
	a := &p.task.attempt
	if len(a.Graph) > 0 {
		if !bytes.Equal(graph, a.Graph) {
			return taskChanged()
		}
		return nil
	}
	a.Graph = graph
	return m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		return tx.Tasks().BindGraph(ctx, *a, p.pendingSteps())
	})
}

func (p *workPlan) inputHash(job workJob, input string, run storage.Run) (string, error) {
	target := p.task.targets[job.Target]
	ids := make([]string, 0, len(job.Needs))
	for _, d := range job.Needs {
		ids = append(ids, p.plan.Steps[d-1].ID)
	}
	raw, err := json.Marshal([]any{"plan-node/v1", p.task.attempt.TaskID, run.InputMessageID, run.BotID, run.BotRevision,
		p.plan.Steps[job.Step-1].ID, taskPolicyVersion, job.Instructions, target.Destination, target.Model, taskDigest(input), ids})
	if err != nil {
		return "", err
	}
	return taskDigest(string(raw)), nil
}

// One dispatch is owned by a single child until the wave returns its result.
type taskDispatch struct {
	task      *planExecution
	target    int
	step      storage.TaskCheckpoint
	call      storage.ModelCall
	sent      bool
	confirmed bool
}

func (d *taskDispatch) register(ctx context.Context, tx storage.Tx, call storage.ModelCall, reservation int) error {
	if err := d.task.checkTarget(ctx, tx, d.target); err != nil {
		return err
	}
	a := d.task.attempt
	run, err := tx.Runs().Get(ctx, a.RunID)
	if err != nil {
		return err
	}
	bot, err := tx.Bots().Get(ctx, run.BotID)
	if err != nil {
		return err
	}
	if bot.Revision != run.BotRevision {
		return taskChanged()
	}
	if a.TokenLimit > 0 {
		spent, err := tx.Tasks().Spent(ctx, a.TaskID)
		if err != nil {
			return err
		}
		if spent+reservation > a.TokenLimit {
			return apperr.New(apperr.CodeContextOverflow, "work.token_limit")
		}
	}
	d.step.CallID = call.ID
	d.step.Reserved = reservation
	return tx.Tasks().Dispatch(ctx, call.RunID, d.step)
}

func (d *taskDispatch) charge() int {
	if !d.sent {
		return 0
	}
	n := d.step.Reserved
	c := d.call
	if c.InputTokens != nil && c.OutputTokens != nil && !c.Estimated {
		in, out := *c.InputTokens, *c.OutputTokens
		if in >= 0 && out >= 0 && in <= 1<<30 && out <= 1<<30 {
			return in + out
		}
	}
	return n
}

// Reject lost or ambiguous results conservatively. Only an explicit rejection
// or confirmed remote cancellation can rule out a second charge on retry.
func (d *taskDispatch) uncertain(code apperr.Code) bool {
	if !d.sent || d.confirmed {
		return false
	}
	switch code {
	case apperr.CodeRateLimited, apperr.CodeInvalidCredentials, apperr.CodeUnsupportedCapability, apperr.CodeContextOverflow:
		return false
	default:
		return true
	}
}

type taskEvent struct {
	kind storage.RunEventKind
	data map[string]any
}

func (m *Manager) commitTaskEvents(ctx context.Context, ar *activeRun, s *runExecutionState, write func(storage.Tx) error, events ...taskEvent) error {
	saved := make([]storage.RunEvent, len(events))
	for i, e := range events {
		raw, err := json.Marshal(e.data)
		if err != nil {
			return err
		}
		saved[i] = storage.RunEvent{RunID: ar.team.run.ID, Seq: s.seq + int64(i) + 1, Kind: e.kind, Payload: raw, CreatedAt: time.Now().UTC()}
	}
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		if err := write(tx); err != nil {
			return err
		}
		for _, e := range saved {
			if err := tx.Runs().AppendEvent(ctx, e); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return apperr.New(apperr.CodeStorageUnavailable, "task.commit_failed")
	}
	s.seq += int64(len(saved))
	for _, e := range saved {
		m.emitEvent(ar, e)
	}
	return nil
}

func (m *Manager) requestTaskWave(ctx context.Context, ar *activeRun, s *runExecutionState, wave []workJob, ids []string, events []map[string]any) error {
	eventList := make([]taskEvent, len(wave))
	for i, j := range wave {
		events[i]["stepId"] = ar.work.plan.Steps[j.Step-1].ID
		eventList[i] = taskEvent{storage.EventToolRequested, events[i]}
	}
	return m.commitTaskEvents(ctx, ar, s, func(tx storage.Tx) error {
		for i, j := range wave {
			if err := tx.Tasks().Request(ctx, ar.team.run.ID, ar.work.plan.Steps[j.Step-1].ID, ids[i]); err != nil {
				return err
			}
		}
		return nil
	}, eventList...)
}

func (m *Manager) commitTaskAnswer(ctx context.Context, ar *activeRun, s *runExecutionState, j workJob, r workAnswer, event map[string]any) error {
	a := ar.work.task.attempt
	c := storage.TaskCheckpoint{StepID: ar.work.plan.Steps[j.Step-1].ID, State: "succeeded"}
	var events []taskEvent
	if r.err != nil {
		c.State = event["status"].(string)
		c.ErrorCode = string(errorCodeOr(r.err, apperr.CodeProviderUnavailable))
	} else {
		c.ArtifactID = "artifact_" + uuid.NewString()
		event["artifactId"] = c.ArtifactID
	}
	d := r.dispatch
	if d != nil && d.call.ID != "" {
		c.CallID = d.call.ID
		c.Charged = d.charge()
		event["modelCallId"] = c.CallID
		if r.err != nil && d.uncertain(apperr.Code(c.ErrorCode)) {
			c.State = "uncertain"
			event["uncertain"] = true
		}
		if r.usage != nil {
			events = append(events, taskEvent{storage.EventUsage, usagePayload(j.Step, r.usage)})
		}
	}
	events = append(events, taskEvent{storage.EventToolFinished, event})
	return m.commitTaskEvents(ctx, ar, s, func(tx storage.Tx) error {
		if c.CallID != "" {
			if err := tx.Conversations().EndCall(ctx, d.call); err != nil {
				return err
			}
		}
		if c.ArtifactID != "" {
			if err := tx.Tasks().SaveArtifact(ctx, a.TaskID, storage.TaskArtifact{ID: c.ArtifactID, StepID: c.StepID, RunID: a.RunID, Body: r.text, Digest: taskDigest(r.text)}); err != nil {
				return err
			}
		}
		return tx.Tasks().Finish(ctx, a.RunID, c)
	}, events...)
}

func finishTask(ctx context.Context, tx storage.Tx, p *workPlan, assistant string, completed bool, fields map[string]any) error {
	a := p.task.attempt
	if err := tx.Tasks().Reconcile(ctx, a.RunID); err != nil {
		return err
	}
	steps, err := tx.Tasks().Steps(ctx, a.RunID)
	if err != nil {
		return err
	}
	saved := 0
	for _, c := range steps {
		if c.ArtifactID != "" {
			saved++
		}
	}
	fields["taskId"], fields["saved"], fields["total"] = a.TaskID, saved, len(p.pendingSteps())
	if !completed || assistant == "" {
		return nil
	}
	msg, err := tx.Messages().Get(ctx, assistant)
	if err != nil {
		return err
	}
	report := storage.TaskArtifact{ID: "artifact_" + uuid.NewString(), RunID: a.RunID, MessageID: assistant, Digest: taskDigest(joinTextParts(msg.Parts))}
	fields["reportId"] = report.ID
	return tx.Tasks().SaveArtifact(ctx, a.TaskID, report)
}
