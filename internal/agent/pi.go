package agent

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// A Pi agent lives for exactly one Run. Pi drives turn scheduling and sequential
// tool calls. The provider adapter owns credentials, transport and token limits.
// Only the original provider proposals may cross the approval boundary.
type piRun struct {
	manager     *Manager
	active      *activeRun
	run         storage.Run
	adapter     provider.Adapter
	request     provider.Request
	state       *runExecutionState
	step, limit int
	outcome     provider.Outcome
	waiting     map[string]int
	seenCalls   map[string]string
	exchanges   []toolExchange
	text        strings.Builder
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
	if err := worker.Send(map[string]any{
		"protocol": piworker.Protocol, "type": "run", "limit": p.limit, "instructions": req.Instructions, "messages": messages, "tools": defs,
		"model": req.Model.ModelID, "provider": req.Model.ProviderID,
		"window": req.Model.Capabilities.ContextWindow, "output": req.MaxOutputTokens,
	}); err != nil {
		return err
	}

	invalid := apperr.New(apperr.CodeProviderUnavailable, "pi.invalid_frame")
	for {
		var frame struct {
			Type, ID, Name string
			Step, Limit    int
		}
		if worker.Read(&frame) != nil {
			return invalid
		}
		switch frame.Type {
		case "complete":
			if p.step == 0 || p.outcome.StopReason == "tool_calls" && len(p.exchanges) > 0 {
				return invalid
			}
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
			if p.step == 0 && p.limit == 0 && frame.Limit > 0 && frame.Limit <= 64 {
				p.limit = frame.Limit
			}
			if frame.Limit != p.limit || frame.Step != p.step+1 || p.step >= p.limit {
				return invalid
			}
			if p.step > 0 {
				if len(p.exchanges) == 0 || p.outcome.StopReason != "tool_calls" {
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
			if err := worker.Send(map[string]any{"text": p.text.String(), "calls": calls, "reason": p.outcome.StopReason}); err != nil {
				return err
			}
		case "tool":
			idx, ok := p.waiting[frame.ID]
			if !ok || p.exchanges[idx].proposal.ToolName != frame.Name {
				return invalid
			}
			delete(p.waiting, frame.ID)
			exchange := &p.exchanges[idx]
			value, blocked, err := p.manager.handleToolProposal(ctx, context.Background(), p.active, p.run, &p.state.sources, &exchange.proposal, &p.state.seq, &p.state.currentStatus)
			if blocked {
				p.state.runBlocked = true
				return nil
			}
			if err != nil {
				p.outcome.Err = apperr.New(errorCodeOr(err, apperr.CodeToolDenied), "pi.tool_failed")
				return nil
			}
			exchange.content = value
			if err := worker.Send(map[string]string{"text": value}); err != nil {
				return err
			}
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
				p.text.WriteString(ev.TextDelta)
				return p.manager.appendAssistantDelta(bg, p.active, p.run, p.state, ev.TextDelta)
			}
		case provider.StreamEventToolProposal:
			if len(p.request.Tools) == 0 || !p.request.Model.Capabilities.ToolCalls {
				return apperr.New(apperr.CodeUnsupportedCapability, "provider.tools_unsupported")
			}
			if ev.ToolProposal == nil {
				return nil
			}
			prop := *ev.ToolProposal
			prop.CallID = strings.TrimSpace(prop.CallID)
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
	if p.state.summaryAttempted || p.outcome.Usage != nil || p.step > 1 || p.outcome.StopReason == "tool_calls" {
		usage := usagePayload(p.step, p.outcome.Usage)
		if err := p.manager.appendRunEvent(bg, p.active, p.run.ID, &p.state.seq, storage.EventUsage, usage); err != nil && p.outcome.Err == nil {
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
