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

// replaySourceTx loads the latest terminal attempt and verifies that the
// conversation's current effective plan is a different revision of the same
// anchored plan lineage with an unchanged goal.
func (s TaskResumeSource) replaySourceTx(ctx context.Context, tx storage.Tx) (*workPlan, storage.Run, storage.Bot, error) {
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
	if current.conv.BotID != r.BotID || current.conv.ActiveLeafMessageID == nil ||
		(current.plan.Anchor == a.PlanAnchor && current.plan.Revision == a.PlanRevision) || current.plan.Revision < 1 {
		return nil, r, bot, taskChanged()
	}
	oldPlan, err := tx.Conversations().PlanVersion(ctx, a.ConversationID, a.PlanAnchor, a.PlanRevision)
	if err != nil {
		return nil, r, bot, err
	}
	if err := verifyPlanLine(ctx, tx.Conversations(), s.ConversationID, current.plan, oldPlan); err != nil {
		return nil, r, bot, err
	}
	// Goal changes require a fresh task rather than a partial replay.
	if current.plan.Goal != oldPlan.Goal || a.PolicyVersion != taskPolicyVersion ||
		normalizePlan(&current.plan) != nil ||
		!slices.ContainsFunc(current.plan.Steps, func(step storage.PlanStep) bool { return !step.Done }) {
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
	var targets []taskTarget
	if json.Unmarshal(a.Targets, &targets) != nil || len(targets) < 1 || len(targets) > 2 {
		return nil, r, bot, taskChanged()
	}
	p := &workPlan{
		plan: current.plan,
		task: &planExecution{attempt: a, targets: targets},
		WorkOptions: WorkOptions{
			Mode:         "plan",
			PlanRevision: current.plan.Revision,
			PlanAnchor:   current.plan.Anchor,
		},
	}
	for _, target := range targets {
		p.Targets = append(p.Targets, target.Target)
	}
	p.prompt = strings.TrimSpace(joinTextParts(input.Parts))
	if !p.valid(StartRunInput{Content: p.prompt, ProviderID: r.ProviderID, ModelID: r.ModelID}) {
		return nil, r, bot, taskChanged()
	}
	return p, r, bot, nil
}

// inheritReplay matches unchanged steps by stable step ID and exact input hash.
// Any edited step, routing change, dependency change, or transitive dependent
// of an invalidated step remains pending for recomputation.
func (p *workPlan) inheritReplay(ctx context.Context, tx storage.Tx, waves [][]workJob, r storage.Run, oldRows []storage.TaskCheckpoint) error {
	if len(oldRows) == 0 {
		return nil
	}
	a := p.task.attempt
	oldByStep := make(map[string]storage.TaskCheckpoint, len(oldRows))
	for _, c := range oldRows {
		oldByStep[c.StepID] = c
	}
	posIdx := make(map[int]int, len(p.task.inherited))
	for i, c := range p.task.inherited {
		posIdx[c.Position] = i
	}
	for _, wave := range waves {
		for _, j := range wave {
			i := posIdx[j.Step]
			stepID := p.plan.Steps[j.Step-1].ID
			prev, ok := oldByStep[stepID]
			if !ok || (prev.State != "succeeded" && prev.State != "reused") || prev.ArtifactID == "" {
				continue
			}
			input := p.input(j, p.task.answers)
			if input == "" {
				// At least one direct dependency is invalidated and will recompute.
				continue
			}
			hash, err := p.inputHash(j, input, r)
			if err != nil {
				return err
			}
			if hash != prev.InputHash {
				continue
			}
			artifact, err := verifiedArtifact(ctx, tx, a.ConversationID, a.TaskID, prev.ArtifactID)
			if err != nil {
				return err
			}
			if artifact.StepID != stepID || artifact.RunID != prev.ProducerRunID {
				return taskChanged()
			}
			producer, err := tx.Tasks().Attempt(ctx, a.ConversationID, a.TaskID, artifact.RunID)
			if err != nil {
				return err
			}
			if producer.Number > a.Number || (prev.State == "succeeded") != (producer.RunID == a.RunID) {
				return taskChanged()
			}
			p.task.answers[j.Step] = workAnswer{text: artifact.Body}
			inherited := &p.task.inherited[i]
			inherited.State = "reused"
			inherited.ArtifactID = artifact.ID
			inherited.ProducerRunID = artifact.RunID
			inherited.InputHash = hash
		}
	}
	return nil
}

func (v *resumeReview) verifyReplay(ctx context.Context, tx storage.Tx, graph []byte) error {
	p, r, bot, err := v.source.replaySourceTx(ctx, tx)
	if err != nil {
		return err
	}
	old := v.work.task
	a := p.task.attempt
	if !bytes.Equal(a.Targets, old.attempt.Targets) || p.prompt != v.work.prompt ||
		r.BotRevision != v.run.BotRevision || r.Status != v.run.Status || r.LastSeq != v.run.LastSeq ||
		p.plan.Anchor != v.work.plan.Anchor || p.plan.Revision != v.work.plan.Revision || !p.validate(v.waves) {
		return taskChanged()
	}
	p.task.adapters = old.adapters
	for i := range p.Targets {
		if err := p.task.checkTarget(ctx, tx, i); err != nil {
			return err
		}
	}
	oldRows, err := tx.Tasks().Steps(ctx, a.RunID)
	if err != nil {
		return err
	}
	consistent, err := tx.Tasks().HistoryConsistent(ctx, a.TaskID, a.RunID)
	if err != nil {
		return err
	}
	if !consistent {
		return taskChanged()
	}
	spent, err := tx.Tasks().Spent(ctx, a.TaskID)
	if err != nil {
		return err
	}
	p.task.spent = spent
	p.task.answers = map[int]workAnswer{}
	p.task.inherited = p.pendingSteps()
	p.task.attempt.Graph = graph
	if err := p.inheritReplay(ctx, tx, v.waves, r, oldRows); err != nil {
		return err
	}
	details, err := p.details(v.waves, p.task.inherited)
	if err != nil {
		return err
	}
	pendingSteps := map[string]bool{}
	for _, c := range p.task.inherited {
		if c.State == "pending" {
			pendingSteps[c.StepID] = true
		}
	}
	preview := TaskResumePreview{
		Steps:          details,
		UnknownCalls:   []string{},
		CancelledSteps: []string{},
		Stopped:        r.Status == storage.RunStatusCancelled,
		Spent:          spent,
		TokenLimit:     a.TokenLimit,
	}
	risks, err := tx.Tasks().Risks(ctx, a.TaskID, p.plan.Steps)
	if err != nil {
		return err
	}
	for _, risk := range risks {
		if !pendingSteps[risk.StepID] {
			continue
		}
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
	preview.NewCalls = len(details) - len(p.task.answers)
	if preview.NewCalls > 0 && a.TokenLimit > 0 && spent >= a.TokenLimit {
		return apperr.New(apperr.CodeContextOverflow, "work.token_limit")
	}
	digests := make([]string, len(details))
	for i, step := range details {
		if answer, ok := p.task.answers[step.Checkpoint.Position]; ok {
			digests[i] = taskDigest(answer.text)
		}
	}
	data, err := json.Marshal([]any{"replay-preview/v1", digests, v.source, a.Number, r.LastSeq, r.BotRevision, p.plan, taskDigest(p.prompt), graph, a.Targets, preview})
	if err != nil {
		return err
	}
	preview.PreviewHash = taskDigest(string(data))
	v.work, v.run, v.bot, v.preview = p, r, bot, preview
	return nil
}

func (m *Manager) reviewReplay(ctx context.Context, s TaskResumeSource) (*resumeReview, error) {
	if m.disableTaskResume {
		return nil, apperr.New(apperr.CodeUnsupportedCapability, "task.resume_disabled")
	}
	if !s.valid() {
		return nil, taskChanged()
	}
	v := &resumeReview{source: s}
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		p, r, b, err := s.replaySourceTx(ctx, tx)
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
	err = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		return v.verifyReplay(ctx, tx, graph)
	})
	if err == nil && v.preview.NewCalls > 0 && v.preview.TokenLimit > 0 {
		err = v.checkBudget(ctx, m.store)
	}
	return v, err
}

func (m *Manager) PreviewTaskReplay(ctx context.Context, s TaskResumeSource) (TaskResumePreview, error) {
	v, err := m.reviewReplay(ctx, s)
	if err != nil {
		return TaskResumePreview{}, taskError(err)
	}
	return v.preview, nil
}

func (in *ResumeTaskInput) replayFingerprint() (string, error) {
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
	return taskDigest("replay/v1:" + string(raw)), nil
}

func (m *Manager) ReplayTask(ctx context.Context, in ResumeTaskInput) (TaskAccepted, error) {
	var result TaskAccepted
	if err := m.beginAdmission(); err != nil {
		return result, err
	}
	defer m.endAdmission()
	fp, err := in.replayFingerprint()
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
	v, err := m.reviewReplay(ctx, s)
	if err != nil {
		if retryErr := m.store.WithinTx(ctx, dedup); retryErr != nil || admit.reused {
			return result, taskError(retryErr)
		}
		return result, taskError(err)
	}
	err = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		if err := dedup(ctx, tx); err != nil || admit.reused {
			return err
		}
		if err := v.verifyReplay(ctx, tx, v.work.task.attempt.Graph); err != nil {
			return err
		}
		if !in.matches(v.preview) {
			return resumeConflict()
		}
		p := v.work.task
		if err := anchorReplayPlanTx(ctx, tx, s.ConversationID, v.run.InputMessageID, v.work); err != nil {
			return err
		}
		// Pin the selected endpoint to the question in the same transaction.
		// Until a sibling exists an older answer may shadow the new plan.
		// A crash before T4 must still leave the exact pinned key resumable.
		revision := s.ExpectedRevision
		conv, err := tx.Conversations().Get(ctx, s.ConversationID)
		if err != nil {
			return err
		}
		if conv.ActiveLeafMessageID == nil || *conv.ActiveLeafMessageID != v.run.InputMessageID {
			revision, err = tx.Conversations().UpdateSelection(ctx, s.ConversationID, &v.run.InputMessageID, revision)
			if err != nil {
				return err
			}
		}
		p.attempt.Kind = "replay"
		p.attempt.Number++
		p.attempt.PlanAnchor = v.work.plan.Anchor
		p.attempt.PlanRevision = v.work.plan.Revision
		admit.task, admit.work, admit.botRecord = p, v.work, v.bot
		admit.modelSpec = p.targets[0].Model
		admit.in.ProviderID, admit.in.ModelID = v.run.ProviderID, v.run.ModelID
		if err := admit.persistRun(ctx, tx, v.run.InputMessageID, &v.run.ID, revision); err != nil {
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
	_, err = m.launchRunWorker(runLaunch{
		ctx:        runCtx,
		cancel:     cancel,
		run:        admit.runRecord,
		startEvent: admit.startEvent,
		bot:        v.bot,
		work:       v.work,
		modelSpec:  admit.modelSpec,
		adapter:    admit.task.adapters[0],
		tokenLimit: admit.task.attempt.TokenLimit,
	})
	return result, taskError(err)
}

func anchorReplayPlanTx(ctx context.Context, tx storage.Tx, conversationID, inputMessageID string, work *workPlan) error {
	if work == nil || inputMessageID == "" || work.plan.Anchor == inputMessageID {
		return nil
	}
	plans, err := tx.Conversations().Plans(ctx, conversationID)
	if err != nil {
		return err
	}
	var nextRev int64 = 1
	for _, existing := range plans {
		if existing.Anchor == inputMessageID && existing.Revision >= nextRev {
			nextRev = existing.Revision + 1
		}
	}
	anchored := work.plan
	anchored.ParentAnchor = work.plan.Anchor
	anchored.ParentRevision = work.plan.Revision
	anchored.Anchor = inputMessageID
	anchored.Revision = nextRev
	if err := tx.Conversations().SavePlan(ctx, conversationID, anchored); err != nil {
		return err
	}
	work.plan = anchored
	work.PlanAnchor = anchored.Anchor
	work.PlanRevision = anchored.Revision
	return nil
}
