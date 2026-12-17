package agent

import (
	"context"
	"slices"
	"strings"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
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
	core, err := pinnedRequest(in)
	if err != nil {
		return provider.Request{}, err
	}
	w, err := openPolicy(ctx)
	if err != nil {
		return provider.Request{}, err
	}
	defer w.Close()
	estimate := b.Estimate
	if estimate == nil {
		estimate = fallbackEstimateTokens
	}
	return fitContext(ctx, w, withHistory(core, eligibleHistory(in.Branch)), estimate, resolveBudget(in.Model.Capabilities, in.Budget).InputCapacity(), nil)
}

// eligibleHistory is the single selection rule for both summaries and raw
// requests. The current input can contain transient expansions and is never
// part of the historical record sent to the summarizer.
func eligibleHistory(branch []storage.Message) []*storage.Message {
	if len(branch) == 0 {
		return nil
	}
	history := branch[:len(branch)-1]
	out := make([]*storage.Message, 0, len(history))
	for i := 0; i < len(history); i++ {
		q := &history[i]
		if q.Role != storage.RoleUser || q.CompletionState != storage.CompletionComplete {
			continue
		}
		if i+1 < len(history) && history[i+1].Role == storage.RoleAssistant {
			i++
			if history[i].CompletionState == storage.CompletionComplete {
				out = append(out, q, &history[i])
			}
		} else {
			// An explicitly selected user endpoint may have no reply.
			out = append(out, q)
		}
	}
	return out
}

// A run can fail before the first assistant delta. Its user message is
// complete on disk, but sending it again would silently retry an old task.
// Only check unpaired inputs: a selected answer always wins over failures
// on sibling attempts, and the current input (including a retry) is pinned.
func requestHistory(ctx context.Context, runs storage.RunRepository, branch []storage.Message) ([]*storage.Message, error) {
	history := eligibleHistory(branch)
	var unpaired []string
	for i, msg := range history {
		if msg.Role == storage.RoleUser && (i+1 == len(history) || history[i+1].Role != storage.RoleAssistant) {
			unpaired = append(unpaired, msg.ID)
		}
	}
	if len(unpaired) == 0 {
		return history, nil
	}
	failed, err := runs.ListUnattachedTerminalByInput(ctx, unpaired)
	if err != nil {
		return nil, err
	}
	skip := make(map[string]bool, len(failed))
	for _, run := range failed {
		skip[run.InputMessageID] = true
	}
	return slices.DeleteFunc(history, func(msg *storage.Message) bool { return skip[msg.ID] }), nil
}

// outputReserve is a local planning allowance, never an implicit request cap.
// Keep the previous headroom on a 32K window and scale down for small models.
func outputReserve(caps provider.Capabilities) int {
	if caps.MaxOutputTokens != 0 {
		return caps.MaxOutputTokens
	}
	return min(4096, caps.ContextWindow/8)
}

func resolveBudget(caps provider.Capabilities, budget ContextBudget) ContextBudget {
	if budget.ContextWindow <= 0 {
		budget.ContextWindow = caps.ContextWindow
	}
	if budget.ReservedOutput <= 0 {
		caps.ContextWindow = budget.ContextWindow
		budget.ReservedOutput = outputReserve(caps)
	}
	if budget.SafetyMargin <= 0 {
		budget.SafetyMargin = defaultSafetyMarginTokens
		if budget.SafetyMargin >= budget.ContextWindow-budget.ReservedOutput {
			budget.SafetyMargin = 0
		}
	}

	return budget
}

func resolveInputCapacity(caps provider.Capabilities) int {
	return resolveBudget(caps, ContextBudget{}).InputCapacity()
}

func pinnedRequest(in ContextInput) (provider.Request, error) {
	if len(in.AllowedTools) > 0 && !in.Model.Capabilities.ToolCalls {
		return provider.Request{}, apperr.New(apperr.CodeUnsupportedCapability, "provider.tools_unsupported")
	}
	if len(in.Branch) == 0 {
		return provider.Request{}, apperr.New(apperr.CodeStorageUnavailable, "context.empty_branch")
	}

	budget := resolveBudget(in.Model.Capabilities, in.Budget)
	inputCap := budget.InputCapacity()
	if inputCap <= 0 {
		return provider.Request{}, apperr.New(apperr.CodeContextOverflow, "context.overflow")
	}

	current := in.Branch[len(in.Branch)-1]
	return provider.Request{
		BranchLength: len(in.Branch), RequestID: in.RequestID,
		Model: in.Model, Instructions: in.Bot.Instructions,
		Messages: []provider.TurnMessage{{SourceID: current.ID, Role: current.Role, Content: joinTextParts(current.Parts)}},
		Tools:    in.AllowedTools, MaxOutputTokens: in.Model.Capabilities.MaxOutputTokens,
	}, nil
}

func withHistory(req provider.Request, history []*storage.Message) provider.Request {
	messages := make([]provider.TurnMessage, 0, len(history)+1)
	for _, msg := range history {
		messages = append(messages, provider.TurnMessage{SourceID: msg.ID, Role: msg.Role, Content: joinTextParts(msg.Parts)})
	}
	req.Messages = append(messages, req.Messages...)
	return req
}

// The host only exposes legal cuts. A tool result can never start a turn.
func turnStarts(messages []provider.TurnMessage) []int {
	starts := []int{0}
	for i, msg := range messages {
		if i > 0 && msg.Role == storage.RoleUser && msg.ToolCallID == "" {
			starts = append(starts, i)
		}
	}
	return starts
}

func validStart(messages []provider.TurnMessage, i int) bool {
	return i >= 0 && i < len(messages) && (i == 0 || messages[i].Role == storage.RoleUser && messages[i].ToolCallID == "")
}

type fitChoice struct {
	View, Start int
	Overflow    bool
}

func fitContext(ctx context.Context, w *piworker.Session, req provider.Request, estimate TokenEstimator, capacity int, views []planView) (provider.Request, error) {
	project := func(q fitChoice) (provider.Request, error) {
		if !validStart(req.Messages, q.Start) || q.View < -1 || q.View >= len(views) {
			return provider.Request{}, piworker.ErrProtocol
		}
		r := req
		r.Messages = req.Messages[q.Start:]
		if q.View >= 0 {
			s := &r.Snapshot
			s.MemoryOmitted += len(s.MemoryIDs)
			s.AttachmentOmitted += len(s.AttachmentIDs)
			s.MemoryIDs, s.AttachmentIDs, s.AttachmentTrimmed = nil, nil, 0
			r.Instructions = views[q.View].Text
			s.PlanView = views[q.View].Name
		}
		return r, nil
	}
	var q fitChoice
	err := decide(ctx, w, "fit", map[string]any{"capacity": capacity, "starts": turnStarts(req.Messages), "views": len(views)}, &q, func(q fitChoice) (int, error) {
		r, e := project(q)
		if e != nil {
			return 0, e
		}
		return estimate(ctx, r)
	})
	if err != nil {
		return provider.Request{}, err
	}
	if q.Overflow {
		return provider.Request{}, overflow()
	}
	r, err := project(q)
	if err != nil {
		return provider.Request{}, policyError(ctx, err)
	}
	return r, nil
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
