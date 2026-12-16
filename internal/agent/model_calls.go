package agent

import (
	"context"
	"log/slog"
	"regexp"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// One provider request can be a small part of a run. Assign the transport its
// own correlation ID even on tool follow-ups. No request body is persisted.
type recordedAdapter struct {
	pool   *callPool
	budget *tokenBudget
	provider.Adapter
	store                   storage.Store
	state                   *runExecutionState
	validateText            func() bool
	conversation, run, kind string
	step                    int
}

func (m *Manager) record(a provider.Adapter, conversation, run, kind string, step int) recordedAdapter {
	r := recordedAdapter{Adapter: a, pool: m.pool, kind: kind, step: step}
	if m.store != nil && conversation != "" {
		r.store = m.store
		r.conversation = conversation
		r.run = run
	}
	m.mu.Lock()
	if ar := m.active[run]; ar != nil && ar.team != nil {
		r.budget = &ar.team.budget.tokens
	}
	m.mu.Unlock()
	return r
}

var platformIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,255}$`)

func platformID(value string) string {
	if platformIDPattern.MatchString(value) {
		return value
	}
	return ""
}

func (a recordedAdapter) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	if ctx.Err() != nil {
		return provider.Outcome{Err: apperr.New(apperr.CodeRunCancelled, "run.cancelled")}
	}
	acquireSlot := func() (func(), *apperr.Error) {
		if a.pool == nil {
			return nil, nil
		}
		release, err := a.pool.acquire(ctx, req.Model)
		if err != nil {
			return nil, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
		}
		return release, nil
	}
	if a.store == nil {
		release, err := acquireSlot()
		if err != nil {
			return provider.Outcome{Err: err}
		}
		if release != nil {
			defer release()
		}
		return a.stream(ctx, req, emit, &storage.ModelCall{})
	}
	req.RequestID = a.kind + "_" + uuid.NewString()
	s := req.Snapshot
	s.Counter = req.Model.TokenCounter
	caps := req.Model.Capabilities
	caps.MaxOutputTokens = req.MaxOutputTokens
	s.InputCapacity = resolveInputCapacity(caps)
	s.CapabilityRevision = req.Model.CapabilityRevision
	if req.BranchLength > 0 {
		// A follow-up may have evicted the summary and further raw turns.
		if len(req.Messages) == 0 || !req.Messages[0].Summary {
			s.SummaryEndID, s.SummaryFingerprint, s.SummaryCount = "", "", 0
		}
		for _, msg := range req.Messages {
			if msg.SourceID != "" {
				s.MessageIDs = append(s.MessageIDs, msg.SourceID)
			}
			if msg.ToolCallID != "" {
				s.ToolResults++
				if id := platformID(msg.ToolCallID); id != "" {
					s.ToolCallIDs = append(s.ToolCallIDs, id)
				}
			}
		}
		s.Omitted = max(0, req.BranchLength-len(s.MessageIDs)-s.SummaryCount)
	}
	for _, tool := range req.Tools {
		s.Tools = append(s.Tools, tool.Name)
	}
	estimate, err := a.EstimateTokens(ctx, req)
	if err != nil {
		return provider.Outcome{Err: apperr.New(errorCodeOr(err, apperr.CodeProviderUnavailable), "context.count_failed")}
	}
	// Short classification requests use only the output room left after
	// counting the full draft. Preserve that explicit bound on tiny models.
	if a.kind == "intent" && estimate > s.InputCapacity {
		s.InputCapacity = caps.ContextWindow - req.MaxOutputTokens
	}
	if caps.ContextWindow > 0 && estimate > s.InputCapacity {
		return provider.Outcome{Err: apperr.New(apperr.CodeContextOverflow, "context.overflow")}
	}
	// Acquire concurrency capacity only after local validation and token counting succeed.
	release, poolErr := acquireSlot()
	if poolErr != nil {
		return provider.Outcome{Err: poolErr}
	}
	defer func() {
		if release != nil {
			release()
		}
	}()
	const minBudgetOutputTokens = 64
	clampedOutput, reservation, ok := a.budget.reserveBounded(estimate, req.MaxOutputTokens, minBudgetOutputTokens)
	if !ok {
		return provider.Outcome{Err: apperr.New(apperr.CodeContextOverflow, "work.token_limit")}
	}
	req.MaxOutputTokens = clampedOutput
	s.EstimatedInput = estimate
	s.Window, s.MaxOutput = req.Model.Capabilities.ContextWindow, req.MaxOutputTokens
	start := time.Now()
	c := storage.ModelCall{ID: req.RequestID, ConversationID: a.conversation, RunID: a.run,
		ProviderID: req.Model.ProviderID, ModelID: req.Model.ModelID, Kind: a.kind, Step: a.step,
		Status: "running", CreatedAt: start.UTC(), Snapshot: s}
	// Dispatch is committed at StartCall. Never hold a transaction during I/O.
	err = a.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		sources := s
		if a.state != nil {
			sources = a.state.sources
		}
		if err := tx.Conversations().ValidateSources(ctx, c.ConversationID, sources); err != nil {
			return err
		}
		return tx.Conversations().StartCall(ctx, c)
	})
	if err != nil {
		a.budget.refund(reservation)
		return provider.Outcome{Err: apperr.New(errorCodeOr(err, apperr.CodeStorageUnavailable), "model_call.start_failed")}
	}
	out := a.stream(ctx, req, emit, &c)
	if release != nil {
		release()
		release = nil
	}
	a.budget.settle(reservation, out.Usage)
	c.DurationMS = time.Since(start).Milliseconds()
	c.ProviderMessageID = platformID(out.ProviderMessageID)
	c.ProviderRequestID = platformID(out.ProviderRequestID)
	c.ProviderConversationID = platformID(out.ProviderConversationID)
	if u := out.Usage; u != nil {
		c.InputTokens, c.OutputTokens, c.Estimated = u.InputTokens, u.OutputTokens, u.Estimated
	}
	c.Status = "completed"
	if out.Err != nil {
		c.Status = "failed"
		c.ErrorCode = string(out.Err.Code)
	}
	if out.StopReason == "length" {
		c.Status = "truncated"
	}
	if ctx.Err() == context.Canceled || out.Err != nil && out.Err.Code == apperr.CodeRunCancelled {
		c.Status = "cancelled"
	}
	if ctx.Err() == context.DeadlineExceeded {
		c.Status = "timeout"
	}
	// Preserve cancellation diagnostics without letting an optional final
	// write cause a duplicate provider request.
	finish, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	repo := a.store.Conversations()
	if err := repo.EndCall(finish, c); err != nil {
		// EndCall only updates running rows. Retry the local write, never the model.
		if err = repo.EndCall(finish, c); err != nil {
			slog.Warn("model_call.end_failed")
		}
	}
	return out
}

// Check the provider's terminal signal before recording success or forwarding
// a reply to Pi. A partial delta stays visible locally as a failed response.
func (a recordedAdapter) stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error, c *storage.ModelCall) provider.Outcome {
	// Only a committed delta owns a range of message parts. Tool proposals
	// and summary calls may share the run without contributing any text.
	var proposed bool
	out := a.Adapter.Stream(ctx, req, func(ev provider.StreamEvent) error {
		if err := emit(ev); err != nil {
			return err
		}
		if a.state != nil && ev.Kind == provider.StreamEventTextDelta && ev.TextDelta != "" {
			if c.PartCount == 0 {
				c.MessageID = a.state.assistantMsgID
				c.FirstPart = a.state.nextPartOrd - 1
			}
			c.PartCount++
		}
		if ev.Kind == provider.StreamEventToolProposal && ev.ToolProposal != nil {
			proposed = true
			if id := platformID(ev.ToolProposal.CallID); id != "" {
				c.ProposedToolIDs = append(c.ProposedToolIDs, id)
			}
		}
		return nil
	})
	if a.validateText != nil && out.Err == nil && (out.StopReason != "stop" || !a.validateText()) {
		out.Err = apperr.New(apperr.CodeProviderUnavailable, "work.incomplete")
	}
	if a.state != nil && out.Err == nil {
		// Some compatible providers end plain text with just [DONE].
		// Tool dispatch always requires an explicit finish reason.
		complete := out.StopReason == "stop" || (out.StopReason == "" && !proposed) ||
			(out.StopReason == "tool_calls" && proposed)
		if !complete {
			out.Err = apperr.New(apperr.CodeProviderUnavailable, "provider.incomplete_stream")
		}
	}
	return out
}
