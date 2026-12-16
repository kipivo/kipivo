package agent

import (
	"context"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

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
	ctx, cancel := context.WithTimeout(parent, 8*time.Second)
	defer cancel()
	spec, err := adapter.ResolveModel(ctx, modelID)
	if err != nil || spec.ModelID != modelID || spec.ProviderID != providerID || spec.Capabilities.MaxOutputTokens < 1 {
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
	type intentChoice struct {
		Instructions string
		MaxOutput    int
	}
	var q intentChoice
	caps := spec.Capabilities
	args := map[string]any{"window": caps.ContextWindow, "output": caps.MaxOutputTokens, "margin": defaultSafetyMarginTokens}
	err = decide(ctx, w, "intent", args, &q, func(probe intentChoice) (int, error) {
		r := req
		r.Instructions = probe.Instructions
		return adapter.EstimateTokens(ctx, r)
	})
	if err != nil || !validText(q.Instructions, 8192) || q.MaxOutput < 1 || q.MaxOutput > caps.MaxOutputTokens {
		return "ask", unavailable
	}
	req.Instructions, req.MaxOutputTokens = q.Instructions, q.MaxOutput
	var reply strings.Builder
	result := m.record(adapter, conversationID, "", "intent", 0).Stream(ctx, req, func(ev provider.StreamEvent) error {
		switch ev.Kind {
		case provider.StreamEventTextDelta:
			if reply.Len()+len(ev.TextDelta) > 32 {
				return unavailable
			}
			reply.WriteString(ev.TextDelta)
		case provider.StreamEventUsage:
		default:
			return unavailable
		}
		return nil
	})
	if ctx.Err() != nil {
		return "ask", apperr.New(apperr.CodeProviderTimeout, "chat.intent_timeout")
	}
	if result.Err != nil {
		return "ask", result.Err
	}
	if result.StopReason == "length" {
		return "ask", apperr.New(apperr.CodeContextOverflow, "chat.intent_truncated")
	}
	if result.StopReason != "" && result.StopReason != "stop" {
		return "ask", unavailable
	}
	var resultLabel struct{ Label string }
	if err := decide(ctx, w, "label", map[string]any{"reply": reply.String()}, &resultLabel, nil); err != nil {
		return "ask", err
	}
	switch label := resultLabel.Label; label {
	case "send", "quote", "ask":
		return label, nil
	default:
		return "ask", apperr.New(apperr.CodeProviderUnavailable, "chat.intent_invalid_label")
	}
}
