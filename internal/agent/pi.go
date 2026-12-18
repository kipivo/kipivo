package agent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// A Pi agent lives for exactly one Run. Pi drives turn scheduling and grouped
// tool calls. The provider adapter owns credentials, transport and token limits.
// Only the original provider proposals may cross the approval boundary.
type piRun struct {
	manager          *Manager
	active           *activeRun
	run              storage.Run
	adapter          provider.Adapter
	request          provider.Request
	state            *runExecutionState
	step, limit      int
	outcome          provider.Outcome
	waiting          map[string]int
	seenCalls        map[string]string
	exchanges        []toolExchange
	text             strings.Builder
	memoryStep       int
	memoryQuote      string
	nextSteps        []string
	scheduleProposal *provider.ToolProposal
}

func (m *Manager) executePi(ctx context.Context, ar *activeRun, run storage.Run, adapter provider.Adapter, req provider.Request, state *runExecutionState, limit int) provider.Outcome {
	p := &piRun{manager: m, active: ar, run: run, adapter: adapter, request: req, state: state, limit: limit}
	err := p.loop(ctx)
	if p.outcome.Err == nil && !state.runBlocked {
		if ctx.Err() != nil {
			p.outcome.Err = apperr.New(apperr.CodeRunCancelled, "run.cancelled")
		} else if err != nil {
			p.outcome.Err = apperr.New(apperr.CodeProviderUnavailable, "pi.runtime_failed")
		}
	}
	if j := state.scheduled; j != nil && p.outcome.Err == nil && !state.runBlocked {
		if j.def.RequireSearch && !state.hasSearchEvidence {
			code := state.searchFailure
			if code == "" {
				code = apperr.CodeEvidenceUnavailable
			}
			p.outcome.Err = apperr.New(code, "schedule.evidence_required")
		} else if strings.TrimSpace(p.text.String()) == "" {
			p.outcome.Err = apperr.New(apperr.CodeProviderUnavailable, "schedule.empty_answer")
		}
	}
	if ar.team != nil && ar.team.job != nil && p.outcome.Err == nil && !state.runBlocked {
		// Only the final model turn crosses back. Exclude intermediate assistant
		// commentary and tool outputs from earlier Pi rounds.
		ar.team.job.answer = delegationResult(p.text.String())
	}
	return p.outcome
}

// Pi can ask for the next model turn or an already proposed tool. It cannot
// supply replacement arguments, credentials, filesystem paths or grants.
// Fail closed on protocol errors. Never replay an ambiguous side effect.
func (p *piRun) loop(ctx context.Context) error {
	worker := p.state.worker
	req := p.request
	messages := make([]map[string]any, 0, len(req.Messages))
	for _, msg := range req.Messages {
		messages = append(messages, map[string]any{"role": msg.Role, "content": msg.Content})
	}
	defs := make([]map[string]any, 0, len(req.Tools))
	for _, def := range req.Tools {
		defs = append(defs, map[string]any{"name": def.Name, "description": def.Description, "parameters": json.RawMessage(def.SchemaJSON)})
	}
	request := map[string]any{
		"type": "run", "limit": p.limit, "instructions": req.Instructions, "messages": messages, "tools": defs,
		"model": req.Model.ModelID, "provider": req.Model.ProviderID,
		"window": req.Model.Capabilities.ContextWindow, "output": outputReserve(req.Model.Capabilities),
	}
	invalid := apperr.New(apperr.CodeProviderUnavailable, "pi.invalid_frame")
	for {
		frame, err := worker.Next(request)
		if err != nil {
			return err
		}
		switch frame.Type {
		case "complete":
			if frame.Step != p.step {
				return invalid
			}
			if p.outcome.StopReason == "tool_calls" && p.hasScheduleProposal() && !p.hasExecutableExchange() {
				return p.finishProposal(ctx)
			}
			if p.outcome.StopReason == "tool_calls" && !p.hasExecutableExchange() && p.hasPendingProposal() && strings.TrimSpace(p.text.String()) != "" {
				p.outcome.StopReason = "stop"
			}
			if p.memoryStep != 0 && strings.TrimSpace(p.text.String()) == "" {
				return invalid
			}
			p.publishDraft(nil)
			return nil
		case "limit":
			if p.step != p.limit || frame.Step != p.step || p.outcome.StopReason != "tool_calls" || len(p.exchanges) == 0 {
				return invalid
			}
			p.outcome.Err = apperr.New(apperr.CodeUnsupportedCapability, "run.max_tool_steps")
			return nil
		case "model":
			// Bun chooses the default. Go enforces the explicit host ceiling
			// and rejects any renegotiation after the first turn.
			if p.step == 0 && p.limit == 0 {
				p.limit = frame.Limit
			}
			if frame.Limit != p.limit || frame.Step != p.step+1 || p.step >= p.limit {
				return invalid
			}
			if p.step > 0 {
				if len(p.exchanges) == 0 || p.hasScheduleProposal() || p.hasMemoryAnswer() || p.outcome.StopReason != "tool_calls" {
					return invalid
				}
				if !p.advance(ctx) {
					return nil
				}
			}
			calls := p.stream(ctx)
			if p.outcome.Err != nil {
				return nil
			}
			request = map[string]any{"type": "turn", "step": p.step, "text": p.text.String(), "calls": calls, "reason": p.outcome.StopReason}
		case "tools":
			if frame.Step != p.step || len(p.exchanges) == 0 {
				return invalid
			}
			values, err := p.tools(ctx, frame.Calls)
			if errors.Is(err, piworker.ErrProtocol) {
				return invalid
			}
			if err != nil {
				p.outcome.Err = apperr.New(errorCodeOr(err, apperr.CodeToolDenied), "pi.tool_failed")
				return nil
			}
			if p.state.runBlocked {
				return nil
			}
			request = map[string]any{"type": "results", "step": p.step, "results": values}
		default:
			return invalid
		}
	}
}

// Stream deltas directly to the durable event log. Give Pi the completed
// turn only after the adapter has finished assembling streamed tool arguments.
func (p *piRun) stream(ctx context.Context) []map[string]any {
	p.step++
	p.waiting = map[string]int{}
	if p.seenCalls == nil {
		p.seenCalls = make(map[string]string)
	}
	p.exchanges = nil
	p.text.Reset()
	calls := []map[string]any{}
	bg := context.Background()
	kind := "chat"
	if p.step > 1 {
		kind = "tool_followup"
	} else if p.active.team != nil && p.active.team.job != nil {
		kind = "delegation"
	}
	adapter := p.manager.record(p.adapter, p.run.ConversationID, p.run.ID, kind, p.step)
	adapter.state = p.state
	p.outcome = adapter.Stream(ctx, p.request, func(ev provider.StreamEvent) error {
		switch ev.Kind {
		case provider.StreamEventTextDelta:
			if ev.TextDelta != "" {
				if err := p.manager.appendAssistantDelta(bg, p.active, p.run, p.state, ev.TextDelta); err != nil {
					return err
				}
				p.text.WriteString(ev.TextDelta)
			}
		case provider.StreamEventToolProposal:
			if j := p.state.scheduled; j != nil && (!j.def.RequireSearch || ev.ToolProposal == nil || ev.ToolProposal.ToolName != "web_search") {
				p.state.runBlocked = true
				return apperr.New(apperr.CodeToolDenied, "schedule.tool_denied")
			}
			if len(p.request.Tools) == 0 || !p.request.Model.Capabilities.ToolCalls {
				return apperr.New(apperr.CodeUnsupportedCapability, "provider.tools_unsupported")
			}
			if ev.ToolProposal == nil {
				return nil
			}
			prop := *ev.ToolProposal
			prop.CallID = strings.TrimSpace(prop.CallID)
			if prop.ToolName == proposalTool {
				if p.step != 1 || !p.state.scope.Proposals.Schedule || len(prop.ArgumentsJSON) > maxProposalBytes || prop.CallID == "" || p.scheduleProposal != nil || p.hasExecutableExchange() {
					return apperr.New(apperr.CodeToolDenied, "schedule.invalid_proposal")
				}
				copy := prop
				p.scheduleProposal = &copy
			} else if prop.ToolName == memoryTool {
				if p.memoryStep != 0 {
					return nil
				}
				if !p.state.scope.Proposals.Memory || prop.CallID == "" || len(prop.ArgumentsJSON) > maxProposalBytes {
					return apperr.New(apperr.CodeToolDenied, "tools.invalid_arguments")
				}
				p.memoryStep = p.step
			} else if prop.ToolName == nextStepsTool {
				if !p.state.scope.Proposals.NextSteps || prop.CallID == "" || len(prop.ArgumentsJSON) > maxProposalBytes || len(p.nextSteps) != 0 {
					return nil
				}
				if steps := proposedNextSteps(prop.ArgumentsJSON); len(steps) != 0 {
					p.nextSteps = steps
				}
			} else if p.hasScheduleProposal() {
				return apperr.New(apperr.CodeToolDenied, "schedule.invalid_proposal")
			}
			if prop.CallID == "" {
				prop.CallID = "call_" + uuid.NewString()
			}
			ev.ToolProposal.CallID = prop.CallID
			// A late confirmation must never match another delegation in this run.
			if prev, seen := p.seenCalls[prop.CallID]; seen && (isDelegation(prev) || isDelegation(prop.ToolName)) {
				return apperr.New(apperr.CodeToolDenied, "tools.invalid_arguments")
			}
			p.seenCalls[prop.CallID] = prop.ToolName
			var args map[string]any
			if _, exists := p.waiting[prop.CallID]; exists || len(p.exchanges) >= 32 || json.Unmarshal(prop.ArgumentsJSON, &args) != nil || args == nil {
				return apperr.New(apperr.CodeToolDenied, "tools.invalid_arguments")
			}
			p.waiting[prop.CallID] = len(p.exchanges)
			// Invalid arguments rejected by Pi are never sent for dispatch.
			p.exchanges = append(p.exchanges, toolExchange{proposal: prop, content: `{"status":"denied","errorCode":"INVALID_ARGUMENTS"}`})
			calls = append(calls, map[string]any{"type": "toolCall", "id": prop.CallID, "name": prop.ToolName, "arguments": json.RawMessage(prop.ArgumentsJSON)})
		}
		return nil
	})
	if p.outcome.StopReason == "tool_calls" && len(calls) == 0 && strings.TrimSpace(p.text.String()) != "" {
		p.outcome.StopReason = "stop"
	}
	if (p.hasScheduleProposal() || p.memoryStep == p.step || len(p.nextSteps) != 0) && p.outcome.Err == nil && p.outcome.StopReason != "tool_calls" {
		p.outcome.Err = apperr.New(apperr.CodeProviderUnavailable, "provider.incomplete_stream")
	}
	if p.state.summaryAttempted || p.outcome.Usage != nil || p.step > 1 || p.outcome.StopReason == "tool_calls" {
		usage := usagePayload(p.step, p.outcome.Usage)
		if err := p.manager.appendRunEvent(bg, p.active, p.state, storage.EventUsage, usage); err != nil && p.outcome.Err == nil {
			p.outcome.Err = apperr.New(apperr.CodeStorageUnavailable, "usage.save_failed")
		}
	}
	return calls
}

func (p *piRun) advance(ctx context.Context) bool {
	req, err := nextToolRequest(p.state.worker, ctx, p.adapter, p.request, p.text.String(), p.exchanges, resolveInputCapacity(p.request.Model.Capabilities), p.state.views...)
	if err != nil {
		if ctx.Err() != nil {
			p.outcome.Err = apperr.New(apperr.CodeRunCancelled, "run.cancelled")
		} else {
			p.outcome.Err = apperr.New(errorCodeOr(err, apperr.CodeProviderUnavailable), "pi.followup_failed")
		}
		return false
	}
	p.request = req
	return true
}

func usagePayload(step int, u *provider.Usage) map[string]any {
	usage := map[string]any{"step": step}
	if u != nil {
		usage["input"], usage["output"], usage["estimated"] = u.InputTokens, u.OutputTokens, u.Estimated
	}
	return usage
}
