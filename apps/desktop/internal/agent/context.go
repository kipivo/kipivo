package agent

import (
	"context"
	"strings"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage"
)

const defaultSafetyMarginTokens = 256

// TokenEstimator estimates token counts for a candidate provider request.
type TokenEstimator func(ctx context.Context, req provider.Request) (int, error)

// DefaultContextBuilder builds bounded provider requests from one ancestor branch
// (see docs/context.md).
type DefaultContextBuilder struct {
	Estimate TokenEstimator
}

var _ ContextBuilder = (*DefaultContextBuilder)(nil)

func (b *DefaultContextBuilder) Build(ctx context.Context, in ContextInput) (provider.Request, error) {
	if len(in.AllowedTools) > 0 && !in.Model.Capabilities.ToolCalls {
		return provider.Request{}, apperr.New(apperr.CodeUnsupportedCapability, "provider.tools_unsupported")
	}
	if len(in.Branch) == 0 {
		return provider.Request{}, apperr.New(apperr.CodeStorageUnavailable, "context.empty_branch")
	}

	budget := in.Budget
	if budget.ContextWindow <= 0 {
		budget.ContextWindow = in.Model.Capabilities.ContextWindow
	}
	if budget.ReservedOutput <= 0 {
		budget.ReservedOutput = in.Model.Capabilities.MaxOutputTokens
	}
	if budget.SafetyMargin <= 0 {
		budget.SafetyMargin = defaultSafetyMarginTokens
		if budget.SafetyMargin >= budget.ContextWindow-budget.ReservedOutput {
			budget.SafetyMargin = 0
		}
	}

	inputCap := budget.InputCapacity()
	if inputCap <= 0 {
		return provider.Request{}, apperr.New(apperr.CodeContextOverflow, "context.overflow")
	}

	allTurns := make([]provider.TurnMessage, 0, len(in.Branch))
	for _, msg := range in.Branch {
		allTurns = append(allTurns, provider.TurnMessage{
			Role:    msg.Role,
			Content: joinTextParts(msg.Parts),
		})
	}

	estimate := b.Estimate
	if estimate == nil {
		estimate = fallbackEstimateTokens
	}

	// Required core: instructions + allowed tools + the final (current) turn message.
	currentTurn := allTurns[len(allTurns)-1]
	baseReq := provider.Request{
		RequestID:       in.RequestID,
		Model:           in.Model,
		Instructions:    in.Bot.Instructions,
		Messages:        []provider.TurnMessage{currentTurn},
		Tools:           in.AllowedTools,
		MaxOutputTokens: budget.ReservedOutput,
	}
	requiredTokens, err := estimate(ctx, baseReq)
	if err != nil {
		return provider.Request{}, err
	}
	if requiredTokens > inputCap {
		return provider.Request{}, apperr.New(apperr.CodeContextOverflow, "context.overflow")
	}

	// Add preceding history newest-first while staying within inputCap; stop at the
	// first message that would exceed the budget so the retained suffix stays contiguous.
	retainedReversed := make([]provider.TurnMessage, 0, len(allTurns)-1)
	for i := len(allTurns) - 2; i >= 0; i-- {
		candidate := make([]provider.TurnMessage, 0, len(retainedReversed)+2)
		candidate = append(candidate, allTurns[i])
		for j := len(retainedReversed) - 1; j >= 0; j-- {
			candidate = append(candidate, retainedReversed[j])
		}
		candidate = append(candidate, currentTurn)

		candidateReq := baseReq
		candidateReq.Messages = candidate
		tokens, err := estimate(ctx, candidateReq)
		if err != nil {
			return provider.Request{}, err
		}
		if tokens > inputCap {
			break
		}
		retainedReversed = append(retainedReversed, allTurns[i])
	}

	finalMessages := make([]provider.TurnMessage, 0, len(retainedReversed)+1)
	for j := len(retainedReversed) - 1; j >= 0; j-- {
		finalMessages = append(finalMessages, retainedReversed[j])
	}
	finalMessages = append(finalMessages, currentTurn)

	baseReq.Messages = finalMessages
	return baseReq, nil
}

func joinTextParts(parts []storage.MessagePart) string {
	var sb strings.Builder
	for _, p := range parts {
		if p.Kind == storage.PartKindText {
			sb.WriteString(p.Content)
		}
	}
	return sb.String()
}

func fallbackEstimateTokens(_ context.Context, req provider.Request) (int, error) {
	total := 0
	if req.Instructions != "" {
		total += (len(req.Instructions)+3)/4 + 4
	}
	for _, m := range req.Messages {
		total += (len(m.Content)+3)/4 + 4
	}
	for _, t := range req.Tools {
		total += (len(t.Name)+len(t.Description)+len(t.SchemaJSON)+3)/4 + 8
	}
	return total, nil
}
