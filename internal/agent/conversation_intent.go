package agent

import (
	"context"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

const intentTimeout = 8 * time.Second

// SuggestConversationIntent is advisory. Bypass the run loop so no history,
// tools, Bot instructions or stored messages can enter this classification.
func (m *Manager) SuggestConversationIntent(parent context.Context, providerID, modelID, task string) (string, error) {
	return m.SuggestIntentForConversation(parent, "", providerID, modelID, task)
}

func (m *Manager) SuggestIntentForConversation(parent context.Context, conversationID, providerID, modelID, task string) (string, error) {
	unavailable := apperr.New(apperr.CodeProviderUnavailable, "chat.intent_unavailable")
	task = strings.TrimSpace(task)
	modelID = strings.TrimSpace(modelID)
	if task == "" || addressed(task) || strings.Contains(task, "conv_") || !utf8.ValidString(task) || utf8.RuneCountInString(task) > 512 || strings.ContainsRune(task, 0) ||
		providerID == "" || providerID == provider.FixtureProviderID || modelID == "" || len(modelID) > 512 {
		return "ask", unavailable
	}
	adapter, ok := m.getAdapter(providerID)
	if !ok {
		return "ask", unavailable
	}
	ctx, cancel := context.WithTimeout(parent, intentTimeout)
	defer cancel()
	spec, err := adapter.ResolveModel(ctx, modelID)
	output := outputReserve(spec.Capabilities)
	if err != nil || spec.ModelID != modelID || spec.ProviderID != providerID || output < 1 {
		return "ask", unavailable
	}
	data, _ := json.Marshal(task)
	req := provider.Request{
		Model:    spec,
		Messages: []provider.TurnMessage{{Role: storage.RoleUser, Content: string(data)}},
	}
	w, err := openPolicy(ctx)
	if err != nil {
		return "ask", err
	}
	defer w.Close()
	reply, err := m.askIntent(ctx, w, adapter, conversationID, req, "intent")
	if err != nil {
		return "ask", err
	}
	var resultLabel struct{ Label string }
	if err := decide(ctx, w, "label", map[string]any{"reply": reply}, &resultLabel, nil); err != nil {
		return "ask", err
	}
	switch label := resultLabel.Label; label {
	case "send", "quote", "ask":
		return label, nil
	default:
		return "ask", apperr.New(apperr.CodeProviderUnavailable, "chat.intent_invalid_label")
	}
}

// Classification and draft extraction never enter the interactive run loop.
// Only the preview request after a create decision may propose a tool.
func (m *Manager) askIntent(ctx context.Context, w *piworker.Session, adapter provider.Adapter, conversationID string, req provider.Request, op string) (string, error) {
	unavailable := apperr.New(apperr.CodeProviderUnavailable, "chat.intent_unavailable")
	type intentChoice struct {
		Instructions string
		MaxOutput    int
	}
	var q intentChoice
	caps := req.Model.Capabilities
	output := outputReserve(caps)
	args := map[string]any{"window": caps.ContextWindow, "output": output, "margin": defaultSafetyMarginTokens}
	native := op == "schedule_preview" && caps.ToolCalls
	maxBytes := 32
	if op == "schedule_preview" {
		maxBytes = maxProposalBytes
		if native {
			req.Tools = []provider.ToolDefinition{{Name: previewTool, Description: "填写定时任务的审核草案。不会创建或执行任务。", SchemaJSON: []byte(previewSchema)}}
		} else {
			args["schema"] = previewSchema
		}
	}
	err := decide(ctx, w, op, args, &q, func(probe intentChoice) (int, error) {
		r := req
		r.Instructions = probe.Instructions
		return adapter.EstimateTokens(ctx, r)
	})
	if err != nil || !validText(q.Instructions, 8192) || q.MaxOutput < 1 || q.MaxOutput > output {
		return "", unavailable
	}
	req.Instructions, req.MaxOutputTokens = q.Instructions, q.MaxOutput
	var reply strings.Builder
	var proposal []byte
	var rejected bool
	result := m.record(adapter, conversationID, "", op, 0).Stream(ctx, req, func(ev provider.StreamEvent) error {
		switch ev.Kind {
		case provider.StreamEventTextDelta:
			if len(ev.TextDelta) <= maxBytes-reply.Len() {
				reply.WriteString(ev.TextDelta)
				return nil
			}
		case provider.StreamEventToolProposal:
			p := ev.ToolProposal
			if native && proposal == nil && p != nil && p.ToolName == previewTool && p.CallID != "" && len(p.ArgumentsJSON) > 0 && len(p.ArgumentsJSON) <= maxBytes {
				proposal = append([]byte(nil), p.ArgumentsJSON...)
				return nil
			}
		case provider.StreamEventUsage:
			return nil
		}
		rejected = true
		return unavailable
	})
	if ctx.Err() != nil {
		return "", apperr.New(apperr.CodeProviderTimeout, "chat.intent_timeout")
	}
	if result.Err != nil {
		return "", result.Err
	}
	if result.StopReason == "length" {
		return "", apperr.New(apperr.CodeContextOverflow, "chat.intent_truncated")
	}
	if rejected {
		return "", unavailable
	}
	if proposal != nil {
		if strings.TrimSpace(reply.String()) != "" || result.StopReason != "tool_calls" {
			return "", unavailable
		}
		return string(proposal), nil
	}
	if result.StopReason != "" && result.StopReason != "stop" || native && strings.TrimSpace(reply.String()) != "clarify" {
		return "", unavailable
	}
	return reply.String(), nil
}
