package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"slices"
	"strings"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

type TaskResumeSource struct {
	ConversationID   string `json:"conversationId"`
	TaskID           string `json:"taskId"`
	SourceRunID      string `json:"sourceRunId"`
	ExpectedRevision int64  `json:"expectedRevision"`
}

type TaskResumePreview struct {
	PreviewHash    string           `json:"previewHash"`
	Steps          []TaskStepDetail `json:"steps"`
	UnknownCalls   []string         `json:"unknownCalls"`
	CancelledSteps []string         `json:"cancelledSteps"`
	Stopped        bool             `json:"stopped"`
	Spent          int              `json:"spent"`
	TokenLimit     int              `json:"tokenLimit"`
	NewCalls       int              `json:"newCalls"`
}
type ResumeTaskInput struct {
	Source                  TaskResumeSource `json:"source"`
	ClientRequestID         string           `json:"clientRequestId"`
	PreviewHash             string           `json:"previewHash"`
	AcknowledgedCallIDs     []string         `json:"acknowledgedCallIds"`
	RestartCancelledStepIDs []string         `json:"restartCancelledStepIds"`
	RestartStoppedTask      bool             `json:"restartStoppedTask"`
}
type TaskAccepted struct {
	TaskID    string `json:"taskId"`
	RunID     string `json:"runId"`
	AttemptNo int    `json:"attemptNo"`
}

type resumeReview struct {
	source  TaskResumeSource
	work    *workPlan
	waves   [][]workJob
	preview TaskResumePreview
	run     storage.Run
	bot     storage.Bot
}

func resumeConflict() error { return apperr.New(apperr.CodeRequestConflict, "task.preview_changed") }

func (s TaskResumeSource) valid() bool {
	return validText(s.ConversationID, 256) && validText(s.TaskID, 256) && validText(s.SourceRunID, 256) && s.ExpectedRevision > 0
}

// Re-read these facts inside T0. No adapter resolution or worker exchange
// happens with the SQLite connection held.
func (s TaskResumeSource) sourceTx(ctx context.Context, tx storage.Tx) (*workPlan, storage.Run, storage.Bot, error) {
	var r storage.Run
	var bot storage.Bot
	a, err := tx.Tasks().Attempt(ctx, s.ConversationID, s.TaskID, "")
	if err != nil {
		return nil, r, bot, err
	}
	if a.RunID != s.SourceRunID {
		return nil, r, bot, resumeConflict()
	}
	r, err = tx.Runs().Get(ctx, a.RunID)
	if err != nil {
		return nil, r, bot, err
	}
	if !r.Status.IsTerminal() || r.Trigger != storage.TriggerInteractive || r.ConversationID != a.ConversationID || r.InputMessageID != a.InputMessageID {
		return nil, r, bot, resumeConflict()
	}
	current, err := loadTask(ctx, tx, s.ConversationID, s.ExpectedRevision)
	if err != nil {
		return nil, r, bot, err
	}
	if current.conv.BotID != r.BotID || current.conv.ActiveLeafMessageID == nil || current.plan.Anchor != a.PlanAnchor || current.plan.Revision != a.PlanRevision {
		return nil, r, bot, taskChanged()
	}
	bot, err = tx.Bots().Get(ctx, r.BotID)
	if err != nil {
		return nil, r, bot, err
	}
	if bot.Revision != r.BotRevision {
		return nil, r, bot, taskChanged()
	}
	input, err := tx.Messages().Get(ctx, a.InputMessageID)
	if err != nil {
		return nil, r, bot, err
	}
	if input.ConversationID != a.ConversationID || input.Role != storage.RoleUser {
		return nil, r, bot, taskChanged()
	}
	if leaf := *current.conv.ActiveLeafMessageID; leaf != input.ID {
		msg, err := tx.Messages().Get(ctx, leaf)
		if err != nil {
			return nil, r, bot, err
		}
		if msg.ParentMessageID == nil || *msg.ParentMessageID != input.ID || msg.ProducingRunID == nil || *msg.ProducingRunID == "" || msg.Role != storage.RoleAssistant {
			return nil, r, bot, apperr.New(apperr.CodeStaleSelection, "task.return_to_branch")
		}
		if _, err := tx.Tasks().Attempt(ctx, s.ConversationID, s.TaskID, *msg.ProducingRunID); err != nil {
			return nil, r, bot, taskChanged()
		}
	}
	p, err := loadPinnedPlan(ctx, tx, a)
	if err != nil {
		return nil, r, bot, err
	}
	p.prompt = strings.TrimSpace(joinTextParts(input.Parts))
	if !p.valid(StartRunInput{Content: p.prompt, ProviderID: r.ProviderID, ModelID: r.ModelID}) {
		return nil, r, bot, taskChanged()
	}
	return p, r, bot, nil
}

func (m *Manager) reviewResume(ctx context.Context, s TaskResumeSource) (*resumeReview, error) {
	if m.disableTaskResume {
		return nil, apperr.New(apperr.CodeUnsupportedCapability, "task.resume_disabled")
	}
	if !s.valid() {
		return nil, taskChanged()
	}
	v := &resumeReview{source: s}
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		p, r, b, err := s.sourceTx(ctx, tx)
		if err != nil {
			return err
		}
		v.work, v.run, v.bot = p, r, b
		return nil
	})
	if err != nil {
		return nil, err
	}
	p := v.work
	live, err := m.resolveTaskTargets(ctx, p.Targets)
	if err != nil {
		return nil, err
	}
	if !slices.EqualFunc(p.task.targets, live.targets, taskTarget.matches) {
		return nil, taskChanged()
	}
	p.task.adapters = live.adapters
	policy, err := m.openAdvice(ctx)
	if err != nil {
		return nil, err
	}
	defer policy.Close()
	v.waves, err = p.schedule(ctx, policy)
	if err != nil {
		return nil, err
	}
	graph, err := encodeTaskGraph(v.waves)
	if err != nil {
		return nil, err
	}
	if len(p.task.attempt.Graph) > 0 && !bytes.Equal(graph, p.task.attempt.Graph) {
		return nil, taskChanged()
	}
	err = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		return v.verify(ctx, tx, graph)
	})
	if err == nil && v.preview.NewCalls > 0 && v.preview.TokenLimit > 0 {
		err = v.checkBudget(ctx, m.store)
	}
	return v, err
}

// Token counting is local but can be expensive. Run it outside the SQL
// transaction against an isolated budget. Admission rechecks the exact
// review hash, including the inputs, recipients and remaining balance.
func (v *resumeReview) checkBudget(ctx context.Context, store storage.Store) error {
	p := v.work
	budget := &tokenBudget{limit: v.preview.TokenLimit, spent: v.preview.Spent}
	var last *apperr.Error
	for _, wave := range v.waves {
		for _, j := range wave {
			if _, saved := p.task.answers[j.Step]; saved {
				continue
			}
			input := p.input(j, p.task.answers)
			if input == "" {
				continue
			}
			req := p.workRequest(v.run, j, input, p.task.targets[j.Target].Model)
			a := recordedAdapter{store: store, Adapter: p.task.adapters[j.Target], budget: budget, kind: j.Kind}
			if _, last = a.prepare(ctx, req); last == nil {
				return nil
			}
		}
	}
	if last != nil {
		return last
	}
	return taskChanged()
}

func (v *resumeReview) verify(ctx context.Context, tx storage.Tx, graph []byte) error {
	p, r, bot, err := v.source.sourceTx(ctx, tx)
	if err != nil {
		return err
	}
	old := v.work.task
	a := p.task.attempt
	if !bytes.Equal(a.Targets, old.attempt.Targets) || p.prompt != v.work.prompt || r.BotRevision != v.run.BotRevision || r.Status != v.run.Status || r.LastSeq != v.run.LastSeq ||
		(len(a.Graph) > 0 && !bytes.Equal(a.Graph, graph)) || !p.validate(v.waves) {
		return taskChanged()
	}
	p.task.adapters = old.adapters
	for i := range p.Targets {
		if err := p.task.checkTarget(ctx, tx, i); err != nil {
			return err
		}
	}
	rows, err := tx.Tasks().Steps(ctx, a.RunID)
	if err != nil {
		return err
	}
	if len(a.Graph) == 0 && (len(rows) > 0 || a.Number != 1 || r.LastSeq > 2 || r.Status == storage.RunStatusCompleted) {
		return taskChanged()
	}
	consistent, err := tx.Tasks().HistoryConsistent(ctx, a.TaskID, a.RunID)
	if err != nil {
		return err
	}
	if !consistent {
		return taskChanged()
	}
	details, err := p.details(v.waves, rows)
	if err != nil {
		return err
	}
	spent, err := tx.Tasks().Spent(ctx, a.TaskID)
	if err != nil {
		return err
	}
	p.task.spent = spent
	p.task.answers = map[int]workAnswer{}
	p.task.inherited = p.pendingSteps()
	p.task.attempt.Graph = graph
	preview := TaskResumePreview{Steps: details, UnknownCalls: []string{}, CancelledSteps: []string{}, Stopped: r.Status == storage.RunStatusCancelled, Spent: spent, TokenLimit: a.TokenLimit}
	risks, err := tx.Tasks().Risks(ctx, a.TaskID, p.plan.Steps)
	if err != nil {
		return err
	}
	for _, risk := range risks {
		if risk.State == "uncertain" {
			preview.UnknownCalls = append(preview.UnknownCalls, risk.CallID)
			for i, step := range details {
				if step.Checkpoint.StepID == risk.StepID {
					details[i].UncertainCallID = risk.CallID
				}
			}
		}
		if (risk.State == "cancelled" || risk.ErrorCode == string(apperr.CodeRunCancelled)) && !slices.Contains(preview.CancelledSteps, risk.StepID) {
			preview.CancelledSteps = append(preview.CancelledSteps, risk.StepID)
		}
	}
	if err := p.inherit(ctx, tx, v.waves, r, rows); err != nil {
		return err
	}
	preview.NewCalls = len(details) - len(p.task.answers)
	if preview.NewCalls == 0 && r.Status == storage.RunStatusCompleted {
		return resumeConflict()
	}
	if preview.NewCalls > 0 && a.TokenLimit > 0 && spent >= a.TokenLimit {
		return apperr.New(apperr.CodeContextOverflow, "work.token_limit")
	}
	digests := make([]string, len(details))
	for i, step := range details {
		if answer, ok := p.task.answers[step.Checkpoint.Position]; ok {
			digests[i] = taskDigest(answer.text)
		}
	}
	data, err := json.Marshal([]any{"preview/v1", digests, v.source, a.Number, r.LastSeq, r.BotRevision, p.plan, taskDigest(p.prompt), graph, a.Targets, preview})
	if err != nil {
		return err
	}
	preview.PreviewHash = taskDigest(string(data))
	v.work, v.run, v.bot, v.preview = p, r, bot, preview
	return nil
}

func (p *workPlan) inherit(ctx context.Context, tx storage.Tx, waves [][]workJob, r storage.Run, rows []storage.TaskCheckpoint) error {
	if len(rows) == 0 {
		return nil
	}
	a := p.task.attempt
	indices := map[int]int{}
	for i, c := range rows {
		indices[c.Position] = i
	}
	for _, wave := range waves {
		for _, j := range wave {
			i := indices[j.Step]
			c := rows[i]
			if c.CallID == "" && c.State != "reused" {
				continue
			}
			input := p.input(j, p.task.answers)
			hash, err := p.inputHash(j, input, r)
			if err != nil {
				return err
			}
			if input == "" || hash != c.InputHash {
				return taskChanged()
			}
			if c.State != "succeeded" && c.State != "reused" {
				continue
			}
			artifact, err := verifiedArtifact(ctx, tx, a.ConversationID, a.TaskID, c.ArtifactID)
			if err != nil {
				return err
			}
			if artifact.StepID != c.StepID || artifact.RunID != c.ProducerRunID {
				return taskChanged()
			}
			producer, err := tx.Tasks().Attempt(ctx, a.ConversationID, a.TaskID, artifact.RunID)
			if err != nil {
				return err
			}
			if producer.Number > a.Number || (c.State == "succeeded") != (producer.RunID == a.RunID) {
				return taskChanged()
			}
			p.task.answers[j.Step] = workAnswer{text: artifact.Body}
			inherited := &p.task.inherited[i]
			inherited.State, inherited.ArtifactID, inherited.InputHash = "reused", artifact.ID, hash
		}
	}
	return nil
}

func (m *Manager) PreviewTaskResume(ctx context.Context, s TaskResumeSource) (TaskResumePreview, error) {
	v, err := m.reviewResume(ctx, s)
	if err != nil {
		return TaskResumePreview{}, taskError(err)
	}
	return v.preview, nil
}

func normalizedIDs(ids []string) ([]string, error) {
	if len(ids) > 16 {
		return nil, resumeConflict()
	}
	out := append([]string{}, ids...)
	slices.Sort(out)
	for i, id := range out {
		if !validText(id, 256) || i > 0 && out[i-1] == id {
			return nil, resumeConflict()
		}
	}
	return out, nil
}
func (in *ResumeTaskInput) fingerprint() (string, error) {
	if !in.Source.valid() || !validText(in.ClientRequestID, 256) || strings.TrimSpace(in.ClientRequestID) != in.ClientRequestID || len(in.PreviewHash) != 64 {
		return "", resumeConflict()
	}
	var err error
	in.AcknowledgedCallIDs, err = normalizedIDs(in.AcknowledgedCallIDs)
	if err != nil {
		return "", err
	}
	in.RestartCancelledStepIDs, err = normalizedIDs(in.RestartCancelledStepIDs)
	if err != nil {
		return "", err
	}
	raw, err := json.Marshal(in)
	if err != nil {
		return "", err
	}
	return taskDigest("resume/v1:" + string(raw)), nil
}
func (in ResumeTaskInput) matches(p TaskResumePreview) bool {
	calls := slices.Clone(p.UnknownCalls)
	cancelled := slices.Clone(p.CancelledSteps)
	slices.Sort(calls)
	slices.Sort(cancelled)
	return in.PreviewHash == p.PreviewHash && in.RestartStoppedTask == p.Stopped && slices.Equal(in.AcknowledgedCallIDs, calls) && slices.Equal(in.RestartCancelledStepIDs, cancelled)
}

func (m *Manager) ResumeTask(ctx context.Context, in ResumeTaskInput) (TaskAccepted, error) {
	var result TaskAccepted
	if err := m.beginAdmission(); err != nil {
		return result, err
	}
	defer m.endAdmission()
	fp, err := in.fingerprint()
	if err != nil {
		return result, taskError(err)
	}
	s := in.Source
	admit := &runAdmitter{in: StartRunInput{ConversationID: s.ConversationID, ClientRequestID: in.ClientRequestID, Trigger: storage.TriggerInteractive}, fp: fp}
	dedup := func(ctx context.Context, tx storage.Tx) error {
		reused, err := admit.checkIdempotency(ctx, tx)
		if err != nil || !reused {
			return err
		}
		a, err := tx.Tasks().Attempt(ctx, s.ConversationID, s.TaskID, admit.runID)
		if err != nil {
			return err
		}
		result = TaskAccepted{a.TaskID, a.RunID, a.Number}
		return nil
	}
	if err = m.store.WithinTx(ctx, dedup); err != nil || admit.reused {
		return result, taskError(err)
	}
	v, err := m.reviewResume(ctx, s)
	if err != nil {
		// A racing submission may have won while the policy worker was open.
		if retryErr := m.store.WithinTx(ctx, dedup); retryErr != nil || admit.reused {
			return result, taskError(retryErr)
		}
		return result, taskError(err)
	}
	err = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		if err := dedup(ctx, tx); err != nil || admit.reused {
			return err
		}
		if err := v.verify(ctx, tx, v.work.task.attempt.Graph); err != nil {
			return err
		}
		if !in.matches(v.preview) {
			return resumeConflict()
		}
		p := v.work.task
		// A resume can inherit a replay's plan and artifacts, but has its own kind.
		p.attempt.Kind = "resume"
		p.attempt.Number++
		admit.task, admit.work, admit.botRecord = p, v.work, v.bot
		admit.modelSpec = p.targets[0].Model
		admit.in.ProviderID, admit.in.ModelID = v.run.ProviderID, v.run.ModelID
		if err := admit.persistRun(ctx, tx, v.run.InputMessageID, &v.run.ID, s.ExpectedRevision); err != nil {
			return err
		}
		result = TaskAccepted{s.TaskID, admit.runID, p.attempt.Number}
		return nil
	})
	if err != nil && !m.admissionCommitted(admit) {
		return TaskAccepted{}, taskError(err)
	}
	if admit.reused {
		return result, nil
	}
	runCtx, cancel := context.WithCancel(context.Background())
	_, err = m.launchRunWorker(runLaunch{ctx: runCtx, cancel: cancel, run: admit.runRecord, startEvent: admit.startEvent, bot: v.bot, work: v.work, modelSpec: admit.modelSpec, adapter: admit.task.adapters[0], tokenLimit: admit.task.attempt.TokenLimit})
	return result, taskError(err)
}
