package agent

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

type toolExchange struct {
	proposal provider.ToolProposal
	content  string
}

type runExecutionState struct {
	scheduled         *scheduledJob
	hasSearchEvidence bool
	worker            *piworker.Session
	views             []planView
	sources           storage.ContextSnapshot
	seq               int64
	assistantMsgID    string
	nextPartOrd       int
	currentStatus     storage.RunStatus
	runBlocked        bool
	summaryAttempted  bool
}

func (m *Manager) executeRun(launch runLaunch, ar *activeRun) {
	runCtx, worker, run, bot := launch.ctx, launch.worker, launch.run, launch.bot
	adapter, modelSpec, resolvedInput, address := launch.adapter, launch.modelSpec, launch.resolvedInput, launch.address
	bg := context.Background()
	if !CanTransition(storage.RunStatusQueued, storage.RunStatusRunning) {
		return
	}
	if err := m.store.Runs().UpdateStatus(bg, run.ID, storage.RunStatusQueued, storage.RunStatusRunning, nil); err != nil {
		// A failed write can also leave the run queued. The status CAS
		// preserves an earlier cancellation if it won the race.
		if launch.scheduled != nil || ar.work != nil && ar.work.task != nil {
			m.finishRun(bg, ar, run.ID, "", storage.RunStatusQueued, storage.RunStatusFailed, storage.EventRunFailed, apperr.CodeStorageUnavailable, 2)
		}
		return
	}

	state := &runExecutionState{scheduled: launch.scheduled, seq: 1, currentStatus: storage.RunStatusRunning}
	if worker == nil && (address == nil || address.quote != nil) {
		var err error
		worker, err = m.openRunWorker(runCtx)
		if err != nil {
			m.settleRunOutcome(bg, ar, run.ID, state, provider.Outcome{Err: apperr.New(errorCodeOr(err, apperr.CodeProviderUnavailable), "pi.runtime_failed")})
			return
		}
		defer worker.Close()
	}
	state.worker = worker
	if ar.work != nil {
		outcome := m.executeWork(runCtx, ar, state)
		m.settleRunOutcome(bg, ar, run.ID, state, outcome)
		return
	}
	if address != nil {
		runHere, err := m.executeAddress(runCtx, ar, state, address)
		if err != nil || !runHere {
			var outcome provider.Outcome
			if runCtx.Err() != nil {
				outcome.Err = apperr.New(apperr.CodeRunCancelled, "run.cancelled")
			} else if err != nil {
				outcome.Err = apperr.New(errorCodeOr(err, apperr.CodeToolDenied), "bot.delivery_failed")
			}
			m.settleRunOutcome(bg, ar, run.ID, state, outcome)
			return
		}
		resolvedInput = address.quote.withTask(address.task)
	}
	var plan requestPlan
	var err error
	if launch.scheduled != nil {
		plan, err = m.scheduledPlan(launch)
	} else {
		plan, err = m.prepareInitialRequest(runCtx, bg, worker, ar.team != nil && ar.team.job != nil, run, bot, modelSpec, adapter, resolvedInput)
	}
	if runCtx.Err() != nil {
		m.settleRunOutcome(bg, ar, run.ID, state, provider.Outcome{Err: apperr.New(apperr.CodeRunCancelled, "run.cancelled")})
		return
	}
	if err != nil {
		m.finishRun(bg, ar, run.ID, "", storage.RunStatusRunning, storage.RunStatusFailed, storage.EventRunFailed, errorCodeOr(err, apperr.CodeStorageUnavailable), state.seq+1)
		return
	}

	req := plan.Request
	state.views, state.sources = plan.views, req.Snapshot
	if ar.skillActivation != "" {
		state.sources.SkillActivations = []string{ar.skillActivation}
	}
	if pending := plan.pending; pending != nil {
		state.summaryAttempted = true
		compact, usage, ok := pending.run(runCtx, m.record(adapter, run.ConversationID, run.ID, "summary", 0))
		payload := usagePayload(0, usage)
		payload["summary"] = true
		payload["applied"] = ok
		err := m.appendRunEvent(bg, ar, run.ID, &state.seq, storage.EventUsage, payload)
		if runCtx.Err() != nil {
			m.settleRunOutcome(bg, ar, run.ID, state, provider.Outcome{Err: apperr.New(apperr.CodeRunCancelled, "run.cancelled")})
			return
		}
		if err != nil {
			m.settleRunOutcome(bg, ar, run.ID, state, provider.Outcome{Err: apperr.New(apperr.CodeStorageUnavailable, "usage.save_failed")})
			return
		}
		if ok {
			req = compact
			// A lost cache write must not prevent the actual answer.
			_ = m.store.Conversations().SaveSummary(runCtx, pending.record)
		}
	}
	req.Snapshot.SkillName, req.Snapshot.SkillVersion = ar.skillName, ar.skillVersion
	_, _, _, maxToolSteps := m.getToolRuntime()
	outcome := m.executePi(runCtx, ar, run, adapter, req, state, maxToolSteps)
	m.settleRunOutcome(bg, ar, run.ID, state, outcome)
}

func (m *Manager) prepareInitialRequest(
	runCtx context.Context,
	bg context.Context,
	worker *piworker.Session, child bool,
	run storage.Run,
	bot storage.Bot,
	modelSpec provider.ModelSpec,
	adapter provider.Adapter,
	resolvedInput string,
) (requestPlan, error) {
	// Build ancestor branch context from original parts (never LocalEdit).
	msgs, err := m.store.Messages().ListByConversation(bg, run.ConversationID)
	if err != nil {
		return requestPlan{}, err
	}
	branch, err := chat.WalkBranch(run.ConversationID, msgs, run.InputMessageID)
	if err != nil {
		return requestPlan{}, err
	}
	if resolvedInput != "" && len(branch) > 0 {
		branch[len(branch)-1].Parts = []storage.MessagePart{{Kind: storage.PartKindText, Content: resolvedInput}}
	}
	return m.planRequest(runCtx, worker, child, run.ID, run.ConversationID, bot, modelSpec, adapter, branch, run.Trigger)
}

func (m *Manager) appendAssistantDelta(
	bg context.Context,
	ar *activeRun,
	run storage.Run,
	state *runExecutionState,
	delta string,
) error {
	currentSeq := state.seq + 1
	previousID, previousPart := state.assistantMsgID, state.nextPartOrd
	var committedEvent storage.RunEvent
	err := m.store.WithinTx(bg, func(ctx context.Context, tx storage.Tx) error {
		if state.assistantMsgID == "" {
			allMsgs, err := tx.Messages().ListByConversation(ctx, run.ConversationID)
			if err != nil {
				return err
			}
			var maxPos int64
			for _, existing := range allMsgs {
				if existing.Position > maxPos {
					maxPos = existing.Position
				}
			}
			conv, err := tx.Conversations().GetForRun(ctx, run.ConversationID, run.ID)
			if err != nil {
				return err
			}
			state.assistantMsgID = "msg_" + uuid.NewString()
			msg := storage.Message{
				ID:              state.assistantMsgID,
				ConversationID:  run.ConversationID,
				ParentMessageID: &run.InputMessageID,
				Role:            storage.RoleAssistant,
				Position:        maxPos + 1,
				ProducingRunID:  &run.ID,
				CompletionState: storage.CompletionPending,
				Parts: []storage.MessagePart{
					{MessageID: state.assistantMsgID, Ordinal: 0, Kind: storage.PartKindText, Content: delta},
				},
				CreatedAt: time.Now().UTC(),
			}
			state.nextPartOrd = 1
			if err := tx.Messages().Create(ctx, msg); err != nil {
				return err
			}
			if ar.work == nil || ar.work.task == nil || conv.SelectionRevision == ar.work.task.attempt.SelectionRevision {
				if err := tx.Messages().UpdateLastSelectedChild(ctx, run.InputMessageID, state.assistantMsgID); err != nil {
					return err
				}
				if _, err := tx.Conversations().UpdateSelection(ctx, run.ConversationID, &state.assistantMsgID, conv.SelectionRevision); err != nil {
					return err
				}
			}
		} else {
			if err := tx.Messages().AppendPart(ctx, storage.MessagePart{
				MessageID: state.assistantMsgID,
				Ordinal:   state.nextPartOrd,
				Kind:      storage.PartKindText,
				Content:   delta,
			}); err != nil {
				return err
			}
			state.nextPartOrd++
		}

		payload, _ := json.Marshal(map[string]any{
			"messageId": state.assistantMsgID,
			"delta":     delta,
		})
		committedEvent = storage.RunEvent{
			RunID:     run.ID,
			Seq:       currentSeq,
			Kind:      storage.EventMessageAppended,
			Payload:   payload,
			CreatedAt: time.Now().UTC(),
		}
		return tx.Runs().AppendEvent(ctx, committedEvent)
	})
	if err != nil {
		state.assistantMsgID, state.nextPartOrd = previousID, previousPart
		return err
	}
	state.seq = currentSeq
	m.emitEvent(ar, committedEvent)
	return nil
}

func nextToolRequest(worker *piworker.Session,
	runCtx context.Context,
	adapter provider.Adapter,
	req provider.Request,
	assistantText string,
	stepExchanges []toolExchange,
	inputCap int,
	views ...planView,
) (provider.Request, error) {
	// Preserve each call and result pair for the follow-up model request.
	proposals := make([]provider.ToolProposal, 0, len(stepExchanges))
	for _, ex := range stepExchanges {
		proposals = append(proposals, ex.proposal)
	}
	nextMessages := make([]provider.TurnMessage, 0, len(req.Messages)+1+len(stepExchanges))
	nextMessages = append(nextMessages, req.Messages...)
	nextMessages = append(nextMessages, provider.TurnMessage{
		Role:      storage.RoleAssistant,
		Content:   assistantText,
		ToolCalls: proposals,
	})
	for _, ex := range stepExchanges {
		nextMessages = append(nextMessages, provider.TurnMessage{
			ToolCallID: ex.proposal.CallID,
			Content:    ex.content,
		})
	}

	nextReq := req
	nextReq.Messages = nextMessages
	if inputCap <= 0 {
		return provider.Request{}, apperr.New(apperr.CodeContextOverflow, "context.overflow")
	}
	return fitContext(runCtx, worker, nextReq, adapter.EstimateTokens, inputCap, views)
}

func (m *Manager) settleRunOutcome(
	bg context.Context,
	ar *activeRun,
	runID string,
	state *runExecutionState,
	outcome provider.Outcome,
) {
	nextSeq := state.seq + 1
	if state.runBlocked {
		m.finishRun(bg, ar, runID, state.assistantMsgID, state.currentStatus, storage.RunStatusBlocked, storage.EventRunFailed, apperr.CodeToolDenied, nextSeq)
		return
	}
	if outcome.Err == nil {
		m.finishRun(bg, ar, runID, state.assistantMsgID, state.currentStatus, storage.RunStatusCompleted, storage.EventRunCompleted, "", nextSeq)
		return
	}
	if outcome.Err.Code == apperr.CodeRunCancelled {
		m.finishRun(bg, ar, runID, state.assistantMsgID, state.currentStatus, storage.RunStatusCancelled, storage.EventRunCancelled, apperr.CodeRunCancelled, nextSeq)
		return
	}
	code := outcome.Err.Code
	if code == "" {
		code = apperr.CodeProviderUnavailable
	}
	m.finishRun(bg, ar, runID, state.assistantMsgID, state.currentStatus, storage.RunStatusFailed, storage.EventRunFailed, code, nextSeq)
}

func (m *Manager) appendRunEvent(ctx context.Context, ar *activeRun, runID string, seq *int64, kind storage.RunEventKind, payload map[string]any) error {
	*seq++
	raw, _ := json.Marshal(payload)
	ev := storage.RunEvent{
		RunID:     runID,
		Seq:       *seq,
		Kind:      kind,
		Payload:   raw,
		CreatedAt: time.Now().UTC(),
	}
	if err := m.store.Runs().AppendEvent(ctx, ev); err != nil {
		return err
	}
	m.emitEvent(ar, ev)
	return nil
}

func errorCodeOr(err error, fallback apperr.Code) apperr.Code {
	var ae *apperr.Error
	if errors.As(err, &ae) && ae.Code != "" {
		return ae.Code
	}
	return fallback
}

func validatedToolPayload(callID string, validated tools.ValidatedCall, extra map[string]any) map[string]any {
	payload := map[string]any{
		"callId":         callID,
		"toolName":       validated.ToolName,
		"capability":     validated.Capability,
		"displaySummary": validated.DisplaySummary,
		"destination":    validated.Destination,
	}
	for k, v := range extra {
		payload[k] = v
	}
	return payload
}

func (m *Manager) handleToolProposal(
	runCtx context.Context,
	bg context.Context,
	ar *activeRun,
	run storage.Run,
	sources *storage.ContextSnapshot,
	prop *provider.ToolProposal,
	dispatch *preparedTool,
	flush func() error,
	seq *int64,
	currentStatus *storage.RunStatus,
) (resultText string, blocked bool, err error) {
	if runCtx.Err() != nil {
		return "", false, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}
	reg, eval, exec, _ := m.getToolRuntime()
	if reg == nil || eval == nil || exec == nil {
		return "", false, apperr.New(apperr.CodeUnsupportedCapability, "tools.runtime_unavailable")
	}

	callID := strings.TrimSpace(prop.CallID)
	if callID == "" {
		callID = "call_" + uuid.NewString()
	}

	if _, builtin := reg.Get(prop.ToolName); !builtin {
		var err error
		reg, err = m.registryFor(runCtx, run.BotID, run.ID, reg, run.Trigger)
		if err != nil {
			return "", false, err
		}
	}
	validated, spec, valErr := reg.ValidateProposal(prop.ToolName, prop.ArgumentsJSON)
	if valErr != nil {
		code := errorCodeOr(valErr, apperr.CodeToolDenied)
		_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolRequested, map[string]any{
			"callId":   callID,
			"toolName": prop.ToolName,
		})
		_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, map[string]any{
			"callId":    callID,
			"toolName":  prop.ToolName,
			"status":    "denied",
			"errorCode": code,
		})
		return `{"status":"denied","errorCode":"` + string(code) + `"}`, false, nil
	}

	if err := m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolRequested, validatedToolPayload(callID, validated, nil)); err != nil {
		return "", false, err
	}

	evalReq := permissions.EvalRequest{
		CallID:         callID,
		RunID:          run.ID,
		ConversationID: run.ConversationID,
		BotID:          run.BotID,
		Trigger:        run.Trigger,
		Capability:     validated.Capability,
		ArgumentDigest: validated.ArgumentDigest,
	}

	// Delegation is confirmed for the exact task each time. Persistent or
	// turn-wide grants must not silently disclose data across Bots.
	if isDelegation(validated.ToolName) {
		validated.CallID = callID
		*dispatch = preparedTool{call: validated, spec: spec, exec: exec}
		return "", false, nil
	}
	decision, err := eval.Evaluate(bg, evalReq)
	if err != nil {
		return "", false, err
	}

	if decision.Outcome == permissions.DecisionBlocked {
		_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
			"status":    "blocked",
			"errorCode": apperr.CodeToolDenied,
		}))
		return `{"status":"blocked","errorCode":"TOOL_DENIED"}`, true, apperr.New(apperr.CodeToolDenied, "permissions.scheduled_blocked")
	}

	if decision.Outcome == permissions.DecisionAsk {
		// Do not hold an earlier grant across an unrelated approval dialog.
		if err := flush(); err != nil {
			return "", false, err
		}
		var err error
		var shortCircuit string
		decision, shortCircuit, err = m.awaitToolApproval(runCtx, bg, ar, run, eval, evalReq, callID, validated, seq, currentStatus)
		if err != nil || shortCircuit != "" {
			return shortCircuit, false, err
		}
	}

	if decision.Outcome != permissions.DecisionAllow {
		_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
			"status":    "denied",
			"errorCode": apperr.CodeToolDenied,
		}))
		return `{"status":"denied","errorCode":"TOOL_DENIED"}`, false, nil
	}

	if err := m.store.Conversations().ValidateSources(runCtx, run.ConversationID, *sources); err != nil {
		_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{"status": "blocked", "errorCode": errorCodeOr(err, apperr.CodeStorageUnavailable)}))
		return "", false, err
	}
	validated.CallID = callID
	*dispatch = preparedTool{call: validated, spec: spec, exec: exec}
	return "", false, nil
}

func (m *Manager) awaitToolApproval(
	runCtx context.Context,
	bg context.Context,
	ar *activeRun,
	run storage.Run,
	eval *permissions.Evaluator,
	evalReq permissions.EvalRequest,
	callID string,
	validated tools.ValidatedCall,
	seq *int64,
	currentStatus *storage.RunStatus,
) (permissions.Decision, string, error) {
	if !CanTransition(*currentStatus, storage.RunStatusWaitingApproval) {
		return permissions.Decision{}, "", apperr.New(apperr.CodeToolDenied, "run.invalid_transition")
	}
	if err := m.store.Runs().UpdateStatus(bg, run.ID, *currentStatus, storage.RunStatusWaitingApproval, nil); err != nil {
		return permissions.Decision{}, "", err
	}
	*currentStatus = storage.RunStatusWaitingApproval

	approvalID := "appr_" + uuid.NewString()
	timeout := m.getApprovalTimeout()
	expiresAt := m.currentTime().Add(timeout)

	pending := &pendingApproval{
		approvalID:     approvalID,
		callID:         callID,
		toolName:       validated.ToolName,
		capability:     validated.Capability,
		argumentDigest: validated.ArgumentDigest,
		expiresAt:      expiresAt,
		ch:             make(chan approvalResolution, 1),
	}
	ar.setPending(pending)
	defer ar.clearPending(callID)

	suggested := []tools.Capability{tools.CapWebSearch, tools.CapFetchContent}
	if validated.Capability != tools.CapWebSearch && validated.Capability != tools.CapFetchContent {
		suggested = []tools.Capability{validated.Capability}
	}
	if err := m.appendRunEvent(bg, ar, run.ID, seq, storage.EventApprovalRequired, validatedToolPayload(callID, validated, map[string]any{
		"approvalId":            approvalID,
		"expiresAt":             expiresAt.Format(time.RFC3339),
		"suggestedCapabilities": suggested,
	})); err != nil {
		return permissions.Decision{}, "", err
	}

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	var (
		res     approvalResolution
		expired bool
	)
	select {
	case res = <-pending.ch:
	case <-timer.C:
		expired = true
		ar.clearPending(callID)
	case <-runCtx.Done():
		ar.clearPending(callID)
		return permissions.Decision{}, "", apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}

	if err := m.store.Runs().UpdateStatus(bg, run.ID, *currentStatus, storage.RunStatusRunning, nil); err != nil {
		return permissions.Decision{}, "", err
	}
	*currentStatus = storage.RunStatusRunning

	if expired {
		_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
			"approvalId": approvalID,
			"status":     "expired",
			"errorCode":  apperr.CodeApprovalExpired,
		}))
		return permissions.Decision{}, `{"status":"expired","errorCode":"APPROVAL_EXPIRED"}`, nil
	}

	if res.choice == permissions.ChoiceDeny {
		_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
			"status":    "denied",
			"errorCode": apperr.CodeToolDenied,
		}))
		return permissions.Decision{}, `{"status":"denied","errorCode":"TOOL_DENIED"}`, nil
	}

	caps := res.capabilities
	if len(caps) == 0 || validated.Capability != tools.CapWebSearch && validated.Capability != tools.CapFetchContent {
		caps = []tools.Capability{validated.Capability}
	}
	if err := eval.ResolveApproval(bg, permissions.ResolveInput{
		CallID:         callID,
		RunID:          run.ID,
		ConversationID: run.ConversationID,
		BotID:          run.BotID,
		Trigger:        run.Trigger,
		Capabilities:   caps,
		ArgumentDigest: validated.ArgumentDigest,
		Choice:         res.choice,
	}); err != nil {
		return permissions.Decision{}, "", err
	}

	// Re-evaluate live policy right before dispatch (consumes ScopeCall grant).
	decision, err := eval.Evaluate(bg, evalReq)
	return decision, "", err
}

func (m *Manager) commitTool(bg context.Context, ar *activeRun, run storage.Run, validated tools.ValidatedCall, seq *int64, sources *storage.ContextSnapshot, result tools.ToolResult, execErr error) (string, error) {
	callID := validated.CallID
	if execErr != nil {
		code := errorCodeOr(execErr, apperr.CodeProviderUnavailable)
		status := "failed"
		if code == apperr.CodeRunCancelled {
			status = "cancelled"
		}
		err := m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
			"status":    status,
			"errorCode": code,
		}))
		return `{"status":"` + status + `","errorCode":"` + string(code) + `"}`, err
	}

	if result.SkillActivation != "" && !slices.Contains(sources.SkillActivations, result.SkillActivation) {
		sources.SkillActivations = append(sources.SkillActivations, result.SkillActivation)
	}
	logged := result.Content
	if isDelegation(validated.ToolName) || strings.HasPrefix(validated.ToolName, "read_skill_") {
		logged = ""
	}
	if err := m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
		"status":  "completed",
		"content": logged,
		"sources": result.Sources,
	})); err != nil {
		return "", err
	}
	return result.Content, nil
}

func (m *Manager) finishRun(
	ctx context.Context,
	ar *activeRun,
	runID string,
	assistantMsgID string,
	fromStatus storage.RunStatus,
	toStatus storage.RunStatus,
	evKind storage.RunEventKind,
	errCode apperr.Code,
	seq int64,
) {
	ar.mu.Lock()
	if ar.cancelRequested {
		toStatus, evKind, errCode = storage.RunStatusCancelled, storage.EventRunCancelled, apperr.CodeRunCancelled
	}
	settling := make(chan struct{})
	ar.settling = settling
	ar.mu.Unlock()
	if !CanTransition(fromStatus, toStatus) {
		close(settling)
		return
	}
	var errCodePtr *string
	if errCode != "" {
		s := string(errCode)
		errCodePtr = &s
	}

	var committedEvent storage.RunEvent
	commit := func(ctx context.Context, tx storage.Tx) error {
		if err := tx.Runs().UpdateStatus(ctx, runID, fromStatus, toStatus, errCodePtr); err != nil {
			return err
		}
		if assistantMsgID != "" {
			var state storage.CompletionState
			switch toStatus {
			case storage.RunStatusCompleted:
				state = storage.CompletionComplete
			case storage.RunStatusCancelled:
				state = storage.CompletionCancelled
			default:
				state = storage.CompletionFailed
			}
			if err := tx.Messages().UpdateCompletionState(ctx, assistantMsgID, state); err != nil {
				return err
			}
		}
		fields := map[string]any{"status": toStatus, "messageId": assistantMsgID, "errorCode": errCode}
		if ar.work != nil && ar.work.task != nil {
			if err := finishTask(ctx, tx, ar.work, assistantMsgID, toStatus == storage.RunStatusCompleted, fields); err != nil {
				return err
			}
		}
		payload, err := json.Marshal(fields)
		if err != nil {
			return err
		}
		committedEvent = storage.RunEvent{
			RunID:     runID,
			Seq:       seq,
			Kind:      evKind,
			Payload:   payload,
			CreatedAt: time.Now().UTC(),
		}
		return tx.Runs().AppendEvent(ctx, committedEvent)
	}
	err := m.store.WithinTx(ctx, commit)
	if err != nil && ar.work != nil && ar.work.task != nil {
		// Retry only the local transaction. The status CAS prevents a second
		// report or terminal event if a commit succeeded without a response.
		err = m.store.WithinTx(ctx, commit)
		if err != nil {
			// A stale sequence or failed report write must not leave an
			// ownerless active run. Deliver only the durable, unobserved tail.
			if fallbackErr := m.settleAbandoned(ctx, runID, toStatus == storage.RunStatusCancelled); fallbackErr != nil {
				slog.Warn("Run settlement failed, startup recovery required")
			}
			close(settling)
			tail, readErr := m.store.Runs().ListEventsAfter(ctx, runID, seq-1)
			if readErr == nil {
				for _, event := range tail {
					m.emitEvent(ar, event)
				}
			}
			return
		}
	}
	close(settling)
	if err == nil {
		m.emitEvent(ar, committedEvent)
	}
}
