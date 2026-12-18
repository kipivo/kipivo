package agent

import (
	"context"
	"errors"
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
	scope             requestScope
	proposal          *turnDraft
	inputRevision     int64
	assistantRevision int64
	scheduled         *scheduledJob
	hasSearchEvidence bool
	searchFailure     apperr.Code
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

// Admission has already committed the first event. Every exit from execution
// goes through the same terminal transaction, including a failed queue claim.
func (m *Manager) executeRun(launch runLaunch, ar *activeRun) {
	state := &runExecutionState{
		scheduled: launch.scheduled, worker: launch.worker, scope: launch.scope,
		inputRevision: launch.inputRevision,
		seq:           launch.startEvent.Seq, currentStatus: launch.run.Status,
	}
	defer func() {
		if state.worker != nil {
			state.worker.Close()
		}
	}()
	outcome := m.runTurn(launch, ar, state)
	m.finishRun(context.Background(), ar, state, outcome)
}

func (m *Manager) runTurn(launch runLaunch, ar *activeRun, state *runExecutionState) provider.Outcome {
	runCtx, run, bot := launch.ctx, launch.run, launch.bot
	adapter, modelSpec, resolvedInput, address := launch.adapter, launch.modelSpec, launch.resolvedInput, launch.address
	bg := context.Background()
	if !m.grantWebScope(launch) {
		return provider.Outcome{Err: apperr.New(apperr.CodeToolDenied, "permissions.invalid_scope")}
	}
	if err := m.transitionRun(bg, ar, state, storage.RunStatusRunning); err != nil {
		return provider.Outcome{Err: apperr.New(apperr.CodeStorageUnavailable, "run.claim_failed")}
	}
	if state.worker == nil && (address == nil || address.quote != nil) {
		var err error
		state.worker, err = m.openRunWorker(runCtx)
		if err != nil {
			return provider.Outcome{Err: apperr.New(errorCodeOr(err, apperr.CodeProviderUnavailable), "pi.runtime_failed")}
		}
	}
	if ar.work != nil {
		return m.executeWork(runCtx, ar, state)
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
			return outcome
		}
		resolvedInput = address.quote.withTask(address.task)
	}
	var plan requestPlan
	var err error
	if launch.scheduled != nil {
		plan, err = m.scheduledPlan(launch)
	} else {
		plan, err = m.prepareInitialRequest(runCtx, bg, state.worker, launch.scope, run, bot, modelSpec, adapter, resolvedInput)
	}
	if runCtx.Err() != nil {
		return provider.Outcome{Err: apperr.New(apperr.CodeRunCancelled, "run.cancelled")}
	}
	if err != nil {
		return provider.Outcome{Err: apperr.New(errorCodeOr(err, apperr.CodeStorageUnavailable), "run.prepare_failed")}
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
		err := m.appendRunEvent(bg, ar, state, storage.EventUsage, payload)
		if runCtx.Err() != nil {
			return provider.Outcome{Err: apperr.New(apperr.CodeRunCancelled, "run.cancelled")}
		}
		if err != nil {
			return provider.Outcome{Err: apperr.New(apperr.CodeStorageUnavailable, "usage.save_failed")}
		}
		if ok {
			req = compact
			// A lost cache write must not prevent the actual answer.
			_ = m.store.Conversations().SaveSummary(runCtx, pending.record)
		}
	}
	req.Snapshot.SkillName, req.Snapshot.SkillVersion = ar.skillName, ar.skillVersion
	_, _, _, maxToolSteps := m.getToolRuntime()
	return m.executePi(runCtx, ar, run, adapter, req, state, maxToolSteps)
}

func (m *Manager) prepareInitialRequest(
	runCtx context.Context,
	bg context.Context,
	worker *piworker.Session, scope requestScope,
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
	return m.planRequest(runCtx, worker, scope, run.ID, run.ConversationID, bot, modelSpec, adapter, branch, run.Trigger)
}

func (m *Manager) appendAssistantDelta(
	ctx context.Context,
	ar *activeRun,
	run storage.Run,
	state *runExecutionState,
	delta string,
) error {
	id := state.assistantMsgID
	if id == "" {
		id = "msg_" + uuid.NewString()
	}
	err := m.commitRunEvents(ctx, ar, state, func(tx storage.Tx) error {
		if state.assistantMsgID != "" {
			return tx.Messages().AppendPart(ctx, storage.MessagePart{
				MessageID: id, Ordinal: state.nextPartOrd, Kind: storage.PartKindText, Content: delta,
			})
		}
		conv, err := tx.Conversations().GetForRun(ctx, run.ConversationID, run.ID)
		if err != nil {
			return err
		}
		position, err := tx.Messages().NextPosition(ctx, conv.ID)
		if err != nil {
			return err
		}
		msg := storage.Message{
			ID:              id,
			ConversationID:  run.ConversationID,
			ParentMessageID: &run.InputMessageID,
			Role:            storage.RoleAssistant,
			Position:        position,
			ProducingRunID:  &run.ID,
			CompletionState: storage.CompletionPending,
			Parts: []storage.MessagePart{
				{MessageID: id, Ordinal: 0, Kind: storage.PartKindText, Content: delta},
			},
			CreatedAt: time.Now().UTC(),
		}
		if err := tx.Messages().Create(ctx, msg); err != nil {
			return err
		}
		// A model can return its first delta long after the user switched
		// branches. Save the answer under its input without taking focus back.
		if state.scope.Proposals != (ProposalCapabilities{}) && conv.SelectionRevision != state.inputRevision {
			return nil
		}
		if ar.work == nil || ar.work.task == nil || conv.SelectionRevision == ar.work.task.attempt.SelectionRevision {
			if err := tx.Messages().UpdateLastSelectedChild(ctx, run.InputMessageID, id); err != nil {
				return err
			}
			if state.assistantRevision, err = tx.Conversations().UpdateSelection(ctx, run.ConversationID, &id, conv.SelectionRevision); err != nil {
				return err
			}
		}
		return nil
	}, runEvent{storage.EventMessageAppended, map[string]any{"messageId": id, "delta": delta}})
	if err != nil {
		return err
	}
	state.assistantMsgID = id
	state.nextPartOrd++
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
	// Proposal tools are one-shot UI hints. Remove each used slot before a
	// follow-up so a model cannot turn a completed answer into a proposal loop.
	usedMemory := slices.ContainsFunc(proposals, func(p provider.ToolProposal) bool { return p.ToolName == memoryTool })
	usedNextSteps := slices.ContainsFunc(proposals, func(p provider.ToolProposal) bool { return p.ToolName == nextStepsTool })
	nextReq.Tools = slices.DeleteFunc(slices.Clone(req.Tools), func(t provider.ToolDefinition) bool {
		return t.Name == proposalTool || usedMemory && t.Name == memoryTool || usedNextSteps && t.Name == nextStepsTool
	})
	if inputCap <= 0 {
		return provider.Request{}, apperr.New(apperr.CodeContextOverflow, "context.overflow")
	}
	return fitContext(runCtx, worker, nextReq, adapter.EstimateTokens, inputCap, views)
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
	state *runExecutionState,
	prop *provider.ToolProposal,
	dispatch *preparedTool,
	flush func() error,
) (resultText string, blocked bool, err error) {
	run := ar.team.run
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
		err := m.commitRunEvents(bg, ar, state, nil,
			runEvent{storage.EventToolRequested, map[string]any{"callId": callID, "toolName": prop.ToolName}},
			runEvent{storage.EventToolFinished, map[string]any{
				"callId": callID, "toolName": prop.ToolName, "status": "denied", "errorCode": code,
			}},
		)
		return `{"status":"denied","errorCode":"` + string(code) + `"}`, false, err
	}

	if err := m.appendRunEvent(bg, ar, state, storage.EventToolRequested, validatedToolPayload(callID, validated, nil)); err != nil {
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
		if err := m.appendRunEvent(bg, ar, state, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
			"status":    "blocked",
			"errorCode": apperr.CodeToolDenied,
		})); err != nil {
			return "", false, err
		}
		return `{"status":"blocked","errorCode":"TOOL_DENIED"}`, true, apperr.New(apperr.CodeToolDenied, "permissions.scheduled_blocked")
	}

	if decision.Outcome == permissions.DecisionAsk {
		// Do not hold an earlier grant across an unrelated approval dialog.
		if err := flush(); err != nil {
			return "", false, err
		}
		var err error
		var shortCircuit string
		decision, shortCircuit, err = m.awaitToolApproval(runCtx, bg, ar, state, eval, evalReq, validated)
		if err != nil || shortCircuit != "" {
			return shortCircuit, false, err
		}
	}

	if decision.Outcome != permissions.DecisionAllow {
		err := m.appendRunEvent(bg, ar, state, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
			"status":    "denied",
			"errorCode": apperr.CodeToolDenied,
		}))
		return `{"status":"denied","errorCode":"TOOL_DENIED"}`, false, err
	}

	if err := m.store.Conversations().ValidateSources(runCtx, run.ConversationID, state.sources); err != nil {
		payload := validatedToolPayload(callID, validated, map[string]any{"status": "blocked", "errorCode": errorCodeOr(err, apperr.CodeStorageUnavailable)})
		if saveErr := m.appendRunEvent(bg, ar, state, storage.EventToolFinished, payload); saveErr != nil {
			return "", false, saveErr
		}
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
	state *runExecutionState,
	eval *permissions.Evaluator,
	evalReq permissions.EvalRequest,
	validated tools.ValidatedCall,
) (permissions.Decision, string, error) {
	run, callID := ar.team.run, evalReq.CallID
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
	request := runEvent{storage.EventApprovalRequired, validatedToolPayload(callID, validated, map[string]any{
		"approvalId":            approvalID,
		"expiresAt":             expiresAt.Format(time.RFC3339),
		"suggestedCapabilities": suggested,
	})}
	if err := m.transitionRun(bg, ar, state, storage.RunStatusWaitingApproval, request); err != nil {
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

	if expired {
		event := runEvent{storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
			"approvalId": approvalID,
			"status":     "expired",
			"errorCode":  apperr.CodeApprovalExpired,
		})}
		err := m.transitionRun(bg, ar, state, storage.RunStatusRunning, event)
		return permissions.Decision{}, `{"status":"expired","errorCode":"APPROVAL_EXPIRED"}`, err
	}

	if res.choice == permissions.ChoiceDeny {
		event := runEvent{storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
			"status":    "denied",
			"errorCode": apperr.CodeToolDenied,
		})}
		err := m.transitionRun(bg, ar, state, storage.RunStatusRunning, event)
		return permissions.Decision{}, `{"status":"denied","errorCode":"TOOL_DENIED"}`, err
	}

	if err := m.transitionRun(bg, ar, state, storage.RunStatusRunning); err != nil {
		return permissions.Decision{}, "", err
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

func (m *Manager) commitTool(bg context.Context, ar *activeRun, state *runExecutionState, validated tools.ValidatedCall, result tools.ToolResult, execErr error) (string, error) {
	callID := validated.CallID
	if execErr != nil {
		code := errorCodeOr(execErr, apperr.CodeProviderUnavailable)
		// A denied network destination is different from a missing Bot grant.
		// Persist a safe category only, never a URL, query or transport error.
		if validated.Capability == tools.CapWebSearch && code != apperr.CodeRunCancelled {
			state.searchFailure = apperr.CodeSearchUnavailable
			if e, ok := errors.AsType[*apperr.Error](execErr); ok && e.DisplayKey == "tools.disallowed_destination" {
				code = apperr.CodeSearchBlocked
				state.searchFailure = code
			}
		}
		status := "failed"
		if code == apperr.CodeRunCancelled {
			status = "cancelled"
		}
		err := m.appendRunEvent(bg, ar, state, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
			"status":    status,
			"errorCode": code,
		}))
		return `{"status":"` + status + `","errorCode":"` + string(code) + `"}`, err
	}

	logged := result.Content
	if isDelegation(validated.ToolName) || strings.HasPrefix(validated.ToolName, "read_skill_") {
		logged = ""
	}
	if err := m.appendRunEvent(bg, ar, state, storage.EventToolFinished, validatedToolPayload(callID, validated, map[string]any{
		"status":  "completed",
		"content": logged,
		"sources": result.Sources,
	})); err != nil {
		return "", err
	}
	if result.SkillActivation != "" && !slices.Contains(state.sources.SkillActivations, result.SkillActivation) {
		state.sources.SkillActivations = append(state.sources.SkillActivations, result.SkillActivation)
	}
	return result.Content, nil
}
