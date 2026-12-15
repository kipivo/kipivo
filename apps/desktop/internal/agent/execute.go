package agent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

func (m *Manager) executeRun(
	runCtx context.Context,
	ar *activeRun,
	run storage.Run,
	bot storage.Bot,
	adapter provider.Adapter,
	modelSpec provider.ModelSpec,
) {
	bg := context.Background()
	if !CanTransition(storage.RunStatusQueued, storage.RunStatusRunning) {
		return
	}
	if err := m.store.Runs().UpdateStatus(bg, run.ID, storage.RunStatusQueued, storage.RunStatusRunning, nil); err != nil {
		// Already cancelled before starting.
		return
	}

	// Build ancestor branch context from original parts (never LocalEdit).
	msgs, err := m.store.Messages().ListByConversation(bg, run.ConversationID)
	if err != nil {
		m.finishRun(bg, ar, run.ID, "", storage.RunStatusRunning, storage.RunStatusFailed, storage.EventRunFailed, apperr.CodeStorageUnavailable, 2)
		return
	}
	branch, err := chat.WalkBranch(run.ConversationID, msgs, run.InputMessageID)
	if err != nil {
		m.finishRun(bg, ar, run.ID, "", storage.RunStatusRunning, storage.RunStatusFailed, storage.EventRunFailed, apperr.CodeStorageUnavailable, 2)
		return
	}

	_, _, _, maxToolSteps := m.getToolRuntime()
	req, err := m.buildRequest(runCtx, run.ID, run.ConversationID, bot, modelSpec, adapter, branch)
	if err != nil {
		code := apperr.CodeStorageUnavailable
		var appErr *apperr.Error
		if errors.As(err, &appErr) && appErr.Code != "" {
			code = appErr.Code
		}
		m.finishRun(bg, ar, run.ID, "", storage.RunStatusRunning, storage.RunStatusFailed, storage.EventRunFailed, code, 2)
		return
	}

	budget := ContextBudget{
		ContextWindow:  modelSpec.Capabilities.ContextWindow,
		ReservedOutput: modelSpec.Capabilities.MaxOutputTokens,
		SafetyMargin:   defaultSafetyMarginTokens,
	}
	if budget.SafetyMargin >= budget.ContextWindow-budget.ReservedOutput {
		budget.SafetyMargin = 0
	}
	inputCap := budget.InputCapacity()

	var (
		seq            int64 = 1
		assistantMsgID string
		nextPartOrd    int
		currentStatus  = storage.RunStatusRunning
		runBlocked     bool
		outcome        provider.Outcome
	)

	type toolExchange struct {
		proposal provider.ToolProposal
		content  string
	}

	for step := 1; step <= maxToolSteps; step++ {
		var (
			stepText      strings.Builder
			stepExchanges []toolExchange
		)

		outcome = adapter.Stream(runCtx, req, func(ev provider.StreamEvent) error {
			switch ev.Kind {
			case provider.StreamEventToolProposal:
				if !modelSpec.Capabilities.ToolCalls || len(req.Tools) == 0 {
					return apperr.New(apperr.CodeUnsupportedCapability, "provider.tools_unsupported")
				}
				if ev.ToolProposal == nil {
					return nil
				}
				resultText, blocked, err := m.handleToolProposal(runCtx, bg, ar, run, ev.ToolProposal, &seq, &currentStatus)
				if blocked {
					runBlocked = true
				}
				if err != nil {
					return err
				}
				stepExchanges = append(stepExchanges, toolExchange{
					proposal: *ev.ToolProposal,
					content:  resultText,
				})
				return nil
			case provider.StreamEventTextDelta:
				if ev.TextDelta == "" {
					return nil
				}
				stepText.WriteString(ev.TextDelta)
			default:
				return nil
			}
			seq++
			currentSeq := seq
			var committedEvent storage.RunEvent
			err := m.store.WithinTx(bg, func(ctx context.Context, tx storage.Tx) error {
				if assistantMsgID == "" {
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
					conv, err := tx.Conversations().Get(ctx, run.ConversationID)
					if err != nil {
						return err
					}
					assistantMsgID = "msg_" + uuid.NewString()
					msg := storage.Message{
						ID:              assistantMsgID,
						ConversationID:  run.ConversationID,
						ParentMessageID: &run.InputMessageID,
						Role:            storage.RoleAssistant,
						Position:        maxPos + 1,
						ProducingRunID:  &run.ID,
						CompletionState: storage.CompletionPending,
						Parts: []storage.MessagePart{
							{MessageID: assistantMsgID, Ordinal: 0, Kind: storage.PartKindText, Content: ev.TextDelta},
						},
						CreatedAt: time.Now().UTC(),
					}
					nextPartOrd = 1
					if err := tx.Messages().Create(ctx, msg); err != nil {
						return err
					}
					if err := tx.Messages().UpdateLastSelectedChild(ctx, run.InputMessageID, assistantMsgID); err != nil {
						return err
					}
					if _, err := tx.Conversations().UpdateSelection(ctx, run.ConversationID, &assistantMsgID, conv.SelectionRevision); err != nil {
						return err
					}
				} else {
					if err := tx.Messages().AppendPart(ctx, storage.MessagePart{
						MessageID: assistantMsgID,
						Ordinal:   nextPartOrd,
						Kind:      storage.PartKindText,
						Content:   ev.TextDelta,
					}); err != nil {
						return err
					}
					nextPartOrd++
				}

				payload, _ := json.Marshal(map[string]any{
					"messageId": assistantMsgID,
					"delta":     ev.TextDelta,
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
				return err
			}
			m.emitEvent(ar, committedEvent)
			return nil
		})

		// Missing usage in a multi-step run must not make the partial total look complete.
		if outcome.Usage != nil || step > 1 || outcome.StopReason == "tool_calls" {
			usage := map[string]any{"step": step}
			if u := outcome.Usage; u != nil {
				usage["input"], usage["output"], usage["estimated"] = u.InputTokens, u.OutputTokens, u.Estimated
			}
			if err := m.appendRunEvent(bg, ar, run.ID, &seq, storage.EventUsage, usage); err != nil && outcome.Err == nil {
				outcome.Err = apperr.New(apperr.CodeStorageUnavailable, "usage.save_failed")
			}
		}
		if runBlocked || outcome.Err != nil || outcome.StopReason != "tool_calls" || len(stepExchanges) == 0 {
			break
		}
		if step >= maxToolSteps {
			// Stop within the configured step budget and fail explicitly rather than
			// reporting a completed run without a final assistant answer.
			outcome = provider.Outcome{
				Usage: outcome.Usage,
				Err:   apperr.New(apperr.CodeUnsupportedCapability, "run.max_tool_steps"),
			}
			break
		}

		// Preserve each call and result pair for the follow-up model request.
		proposals := make([]provider.ToolProposal, 0, len(stepExchanges))
		for _, ex := range stepExchanges {
			proposals = append(proposals, ex.proposal)
		}
		nextMessages := append([]provider.TurnMessage(nil), req.Messages...)
		nextMessages = append(nextMessages, provider.TurnMessage{
			Role:      storage.RoleAssistant,
			Content:   stepText.String(),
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
		if inputCap > 0 {
			tokens, estErr := adapter.EstimateTokens(runCtx, nextReq)
			if estErr != nil {
				outcome = provider.Outcome{Err: apperr.New(apperr.CodeContextOverflow, "context.overflow")}
				break
			}
			if tokens > inputCap {
				outcome = provider.Outcome{Err: apperr.New(apperr.CodeContextOverflow, "context.overflow")}
				break
			}
		}
		req = nextReq
	}

	nextSeq := seq + 1
	if runBlocked {
		m.finishRun(bg, ar, run.ID, assistantMsgID, currentStatus, storage.RunStatusBlocked, storage.EventRunFailed, apperr.CodeToolDenied, nextSeq)
		return
	}
	if outcome.Err == nil {
		m.finishRun(bg, ar, run.ID, assistantMsgID, currentStatus, storage.RunStatusCompleted, storage.EventRunCompleted, "", nextSeq)
		return
	}
	if outcome.Err.Code == apperr.CodeRunCancelled {
		m.finishRun(bg, ar, run.ID, assistantMsgID, currentStatus, storage.RunStatusCancelled, storage.EventRunCancelled, apperr.CodeRunCancelled, nextSeq)
		return
	}
	code := outcome.Err.Code
	if code == "" {
		code = apperr.CodeProviderUnavailable
	}
	m.finishRun(bg, ar, run.ID, assistantMsgID, currentStatus, storage.RunStatusFailed, storage.EventRunFailed, code, nextSeq)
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

func (m *Manager) handleToolProposal(
	runCtx context.Context,
	bg context.Context,
	ar *activeRun,
	run storage.Run,
	prop *provider.ToolProposal,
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

	validated, spec, valErr := reg.ValidateProposal(prop.ToolName, prop.ArgumentsJSON)
	if valErr != nil {
		code := apperr.CodeToolDenied
		var ae *apperr.Error
		if errors.As(valErr, &ae) && ae.Code != "" {
			code = ae.Code
		}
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

	if err := m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolRequested, map[string]any{
		"callId":         callID,
		"toolName":       validated.ToolName,
		"capability":     validated.Capability,
		"displaySummary": validated.DisplaySummary,
		"destination":    validated.Destination,
	}); err != nil {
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

	decision, err := eval.Evaluate(bg, evalReq)
	if err != nil {
		return "", false, err
	}

	if decision.Outcome == permissions.DecisionBlocked {
		_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, map[string]any{
			"callId":         callID,
			"toolName":       validated.ToolName,
			"capability":     validated.Capability,
			"displaySummary": validated.DisplaySummary,
			"status":         "blocked",
			"errorCode":      apperr.CodeToolDenied,
		})
		return `{"status":"blocked","errorCode":"TOOL_DENIED"}`, true, apperr.New(apperr.CodeToolDenied, "permissions.scheduled_blocked")
	}

	if decision.Outcome == permissions.DecisionAsk {
		if !CanTransition(*currentStatus, storage.RunStatusWaitingApproval) {
			return "", false, apperr.New(apperr.CodeToolDenied, "run.invalid_transition")
		}
		if err := m.store.Runs().UpdateStatus(bg, run.ID, *currentStatus, storage.RunStatusWaitingApproval, nil); err != nil {
			return "", false, err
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

		if err := m.appendRunEvent(bg, ar, run.ID, seq, storage.EventApprovalRequired, map[string]any{
			"approvalId":     approvalID,
			"expiresAt":      expiresAt.Format(time.RFC3339),
			"callId":         callID,
			"toolName":       validated.ToolName,
			"capability":     validated.Capability,
			"displaySummary": validated.DisplaySummary,
			"destination":    validated.Destination,
			"suggestedCapabilities": []tools.Capability{
				tools.CapWebSearch,
				tools.CapFetchContent,
			},
		}); err != nil {
			return "", false, err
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
			return "", false, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
		}

		if err := m.store.Runs().UpdateStatus(bg, run.ID, *currentStatus, storage.RunStatusRunning, nil); err != nil {
			return "", false, err
		}
		*currentStatus = storage.RunStatusRunning

		if expired {
			_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, map[string]any{
				"approvalId":     approvalID,
				"callId":         callID,
				"toolName":       validated.ToolName,
				"capability":     validated.Capability,
				"displaySummary": validated.DisplaySummary,
				"destination":    validated.Destination,
				"status":         "expired",
				"errorCode":      apperr.CodeApprovalExpired,
			})
			return `{"status":"expired","errorCode":"APPROVAL_EXPIRED"}`, false, nil
		}

		if res.choice == permissions.ChoiceDeny {
			_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, map[string]any{
				"callId":         callID,
				"toolName":       validated.ToolName,
				"capability":     validated.Capability,
				"displaySummary": validated.DisplaySummary,
				"destination":    validated.Destination,
				"status":         "denied",
				"errorCode":      apperr.CodeToolDenied,
			})
			return `{"status":"denied","errorCode":"TOOL_DENIED"}`, false, nil
		}

		caps := res.capabilities
		if len(caps) == 0 {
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
			return "", false, err
		}

		// Re-evaluate live policy right before dispatch (consumes ScopeCall grant).
		decision, err = eval.Evaluate(bg, evalReq)
		if err != nil {
			return "", false, err
		}
	}

	if decision.Outcome != permissions.DecisionAllow {
		_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, map[string]any{
			"callId":         callID,
			"toolName":       validated.ToolName,
			"capability":     validated.Capability,
			"displaySummary": validated.DisplaySummary,
			"destination":    validated.Destination,
			"status":         "denied",
			"errorCode":      apperr.CodeToolDenied,
		})
		return `{"status":"denied","errorCode":"TOOL_DENIED"}`, false, nil
	}

	result, execErr := exec.Execute(tools.WithProviderID(runCtx, run.ProviderID), validated, spec)
	if runCtx.Err() != nil {
		return "", false, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}
	if execErr != nil {
		code := apperr.CodeProviderUnavailable
		var ae *apperr.Error
		if errors.As(execErr, &ae) && ae.Code != "" {
			code = ae.Code
		}
		_ = m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, map[string]any{
			"callId":         callID,
			"toolName":       validated.ToolName,
			"capability":     validated.Capability,
			"displaySummary": validated.DisplaySummary,
			"destination":    validated.Destination,
			"status":         "failed",
			"errorCode":      code,
		})
		return `{"status":"failed","errorCode":"` + string(code) + `"}`, false, nil
	}

	if err := m.appendRunEvent(bg, ar, run.ID, seq, storage.EventToolFinished, map[string]any{
		"callId":         callID,
		"toolName":       validated.ToolName,
		"capability":     validated.Capability,
		"displaySummary": validated.DisplaySummary,
		"destination":    validated.Destination,
		"status":         "completed",
		"content":        result.Content,
		"sources":        result.Sources,
	}); err != nil {
		return "", false, err
	}
	return result.Content, false, nil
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
	if !CanTransition(fromStatus, toStatus) {
		return
	}
	var errCodePtr *string
	if errCode != "" {
		s := string(errCode)
		errCodePtr = &s
	}

	var committedEvent storage.RunEvent
	err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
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
		payload, _ := json.Marshal(map[string]any{
			"status":    toStatus,
			"messageId": assistantMsgID,
			"errorCode": errCode,
		})
		committedEvent = storage.RunEvent{
			RunID:     runID,
			Seq:       seq,
			Kind:      evKind,
			Payload:   payload,
			CreatedAt: time.Now().UTC(),
		}
		return tx.Runs().AppendEvent(ctx, committedEvent)
	})
	if err == nil {
		m.emitEvent(ar, committedEvent)
	}
}
