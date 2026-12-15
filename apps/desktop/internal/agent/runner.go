package agent

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/chat"
	"kipivo.local/desktop/internal/permissions"
	"kipivo.local/desktop/internal/provider"
	"kipivo.local/desktop/internal/storage"
	"kipivo.local/desktop/internal/tools"
)

type approvalResolution struct {
	choice       permissions.ApprovalChoice
	capabilities []tools.Capability
}

type pendingApproval struct {
	approvalID     string
	callID         string
	toolName       string
	capability     tools.Capability
	argumentDigest string
	expiresAt      time.Time
	ch             chan approvalResolution
}

type activeRun struct {
	cancel  context.CancelFunc
	mu      sync.Mutex
	subs    map[chan storage.RunEvent]struct{}
	pending *pendingApproval
	closed  bool
}

func newActiveRun(cancel context.CancelFunc) *activeRun {
	return &activeRun{
		cancel: cancel,
		subs:   make(map[chan storage.RunEvent]struct{}),
	}
}

func (a *activeRun) setPending(p *pendingApproval) {
	a.mu.Lock()
	a.pending = p
	a.mu.Unlock()
}

func (a *activeRun) clearPending(callID string) {
	a.mu.Lock()
	if a.pending != nil && a.pending.callID == callID {
		a.pending = nil
	}
	a.mu.Unlock()
}

func (a *activeRun) resolvePending(callID string, res approvalResolution) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed || a.pending == nil || a.pending.callID != callID {
		return apperr.New(apperr.CodeStaleApproval, "permissions.no_pending_approval")
	}
	select {
	case a.pending.ch <- res:
		a.pending = nil
		return nil
	default:
		return apperr.New(apperr.CodeStaleApproval, "permissions.approval_already_resolved")
	}
}

func (a *activeRun) addSub(ch chan storage.RunEvent) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return false
	}
	a.subs[ch] = struct{}{}
	return true
}

func (a *activeRun) removeSub(ch chan storage.RunEvent) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.subs, ch)
}

func (a *activeRun) broadcast(ev storage.RunEvent) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for ch := range a.subs {
		select {
		case ch <- ev:
		default:
			// Slow subscribers fall back to snapshot/replay rather than blocking the run.
		}
	}
}

func (a *activeRun) finish() {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closed {
		return
	}
	a.closed = true
	for ch := range a.subs {
		close(ch)
		delete(a.subs, ch)
	}
}

const (
	defaultMaxToolSteps    = 6
	defaultApprovalTimeout = 2 * time.Minute
)

// Manager implements RunManager backed by a local storage.Store and provider adapters.
type Manager struct {
	store    storage.Store
	adapters map[string]provider.Adapter

	mu              sync.Mutex
	active          map[string]*activeRun
	onEvent         func(storage.RunEvent)
	toolRegistry    *tools.Registry
	evaluator       *permissions.Evaluator
	toolExecutor    tools.Executor
	maxToolSteps    int
	approvalTimeout time.Duration
	now             func() time.Time
	shuttingDown    bool
	wg              sync.WaitGroup
}

// SetToolRuntime attaches the tool registry, permission evaluator, and controlled executor.
func (m *Manager) SetToolRuntime(reg *tools.Registry, eval *permissions.Evaluator, exec tools.Executor) {
	m.mu.Lock()
	m.toolRegistry = reg
	m.evaluator = eval
	m.toolExecutor = exec
	m.mu.Unlock()
}

// SetMaxToolSteps overrides the maximum number of tool-call round trips per run.
func (m *Manager) SetMaxToolSteps(n int) {
	m.mu.Lock()
	m.maxToolSteps = n
	m.mu.Unlock()
}

// SetApprovalTimeout overrides how long a pending tool approval waits before expiring.
func (m *Manager) SetApprovalTimeout(d time.Duration) {
	m.mu.Lock()
	m.approvalTimeout = d
	m.mu.Unlock()
}

// SetClock overrides the wall-clock source for deterministic deadline testing.
func (m *Manager) SetClock(fn func() time.Time) {
	m.mu.Lock()
	m.now = fn
	m.mu.Unlock()
}

func (m *Manager) currentTime() time.Time {
	m.mu.Lock()
	fn := m.now
	m.mu.Unlock()
	if fn != nil {
		return fn().UTC()
	}
	return time.Now().UTC()
}

func (m *Manager) getApprovalTimeout() time.Duration {
	m.mu.Lock()
	d := m.approvalTimeout
	m.mu.Unlock()
	if d <= 0 {
		return defaultApprovalTimeout
	}
	return d
}

// Shutdown stops accepting new runs, cancels all active runs (including waiting approvals),
// and waits for workers to commit terminal states before returning.
func (m *Manager) Shutdown(ctx context.Context) error {
	m.mu.Lock()
	m.shuttingDown = true
	cancels := make([]context.CancelFunc, 0, len(m.active))
	for _, ar := range m.active {
		cancels = append(cancels, ar.cancel)
	}
	m.mu.Unlock()

	for _, cancel := range cancels {
		cancel()
	}

	done := make(chan struct{})
	go func() {
		m.wg.Wait()
		close(done)
	}()

	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (m *Manager) getToolRuntime() (*tools.Registry, *permissions.Evaluator, tools.Executor, int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	maxSteps := m.maxToolSteps
	if maxSteps <= 0 {
		maxSteps = defaultMaxToolSteps
	}
	return m.toolRegistry, m.evaluator, m.toolExecutor, maxSteps
}

// ResolveApproval delivers an explicit user decision for a run currently waiting on approval.
func (m *Manager) ResolveApproval(_ context.Context, runID, callID string, choice permissions.ApprovalChoice, capabilities []tools.Capability) error {
	runID = strings.TrimSpace(runID)
	callID = strings.TrimSpace(callID)
	if runID == "" || callID == "" {
		return apperr.New(apperr.CodeToolDenied, "permissions.invalid_approval")
	}
	switch choice {
	case permissions.ChoiceAllowOnce, permissions.ChoiceAllowRun, permissions.ChoiceAllowBot, permissions.ChoiceDeny:
	default:
		return apperr.New(apperr.CodeToolDenied, "permissions.invalid_choice")
	}

	m.mu.Lock()
	ar := m.active[runID]
	m.mu.Unlock()
	if ar == nil {
		return apperr.New(apperr.CodeStorageUnavailable, "run.not_active")
	}
	return ar.resolvePending(callID, approvalResolution{
		choice:       choice,
		capabilities: append([]tools.Capability(nil), capabilities...),
	})
}

// SetEventSink registers a global callback invoked after each committed run event.
func (m *Manager) SetEventSink(fn func(storage.RunEvent)) {
	m.mu.Lock()
	m.onEvent = fn
	m.mu.Unlock()
}

// RegisterAdapter adds or replaces a provider adapter at runtime.
func (m *Manager) RegisterAdapter(adapter provider.Adapter) {
	if adapter == nil {
		return
	}
	m.mu.Lock()
	m.adapters[adapter.ID()] = adapter
	m.mu.Unlock()
}

// UnregisterAdapter removes a provider adapter by ID.
func (m *Manager) UnregisterAdapter(providerID string) {
	m.mu.Lock()
	delete(m.adapters, providerID)
	m.mu.Unlock()
}

func (m *Manager) getAdapter(providerID string) (provider.Adapter, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	a, ok := m.adapters[providerID]
	return a, ok
}

// ResolveModelCapabilities resolves the authoritative capability snapshot for a provider/model pair.
func (m *Manager) ResolveModelCapabilities(ctx context.Context, providerID, modelID string) (provider.ModelSpec, error) {
	adapter, ok := m.getAdapter(strings.TrimSpace(providerID))
	if !ok {
		return provider.ModelSpec{}, apperr.New(apperr.CodeProviderUnavailable, "provider.not_configured")
	}
	return adapter.ResolveModel(ctx, strings.TrimSpace(modelID))
}

func (m *Manager) emitEvent(ar *activeRun, ev storage.RunEvent) {
	if ar != nil {
		ar.broadcast(ev)
	}
	m.mu.Lock()
	sink := m.onEvent
	m.mu.Unlock()
	if sink != nil {
		sink(ev)
	}
}

var _ RunManager = (*Manager)(nil)

// NewManager constructs a RunManager with the given store and registered provider adapters.
func NewManager(store storage.Store, adapters ...provider.Adapter) *Manager {
	byID := make(map[string]provider.Adapter, len(adapters))
	for _, a := range adapters {
		if a != nil {
			byID[a.ID()] = a
		}
	}
	return &Manager{
		store:    store,
		adapters: byID,
		active:   make(map[string]*activeRun),
	}
}

// Wait blocks until all in-flight background runs have settled (useful in tests and shutdown).
func (m *Manager) Wait() {
	m.wg.Wait()
}

func requestFingerprint(in StartRunInput) string {
	h := sha256.New()
	parts := []string{
		strings.TrimSpace(in.ConversationID),
		string(in.Intent),
		strings.TrimSpace(in.TargetMessageID),
		strings.TrimSpace(in.Content),
		strings.TrimSpace(in.ProviderID),
		strings.TrimSpace(in.ModelID),
	}
	for _, p := range parts {
		h.Write([]byte(p))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

func (m *Manager) StartRun(ctx context.Context, in StartRunInput) (string, error) {
	m.mu.Lock()
	if m.shuttingDown {
		m.mu.Unlock()
		return "", apperr.New(apperr.CodeRunCancelled, "run.shutting_down")
	}

	// Include admitted starts until they either fail or hand off to a worker.
	m.wg.Add(1)
	m.mu.Unlock()
	defer m.wg.Done()
	reqID := strings.TrimSpace(in.ClientRequestID)
	convID := strings.TrimSpace(in.ConversationID)
	providerID := strings.TrimSpace(in.ProviderID)
	modelID := strings.TrimSpace(in.ModelID)
	if reqID == "" || convID == "" || providerID == "" || modelID == "" {
		return "", apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_run_request")
	}
	if in.Intent == "" {
		in.Intent = IntentSend
	}
	if in.Trigger == "" {
		in.Trigger = storage.TriggerInteractive
	}

	adapter, ok := m.getAdapter(providerID)
	if !ok {
		return "", apperr.New(apperr.CodeProviderUnavailable, "provider.not_configured")
	}
	modelSpec, err := adapter.ResolveModel(ctx, modelID)
	if err != nil {
		return "", err
	}

	fp := requestFingerprint(in)
	var (
		runID        string
		reused       bool
		runRecord    storage.Run
		botRecord    storage.Bot
		convRevision int64
	)

	err = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		// 1. Idempotency check BEFORE busy or revision checks.
		existing, err := tx.Runs().FindByClientRequest(ctx, reqID)
		if err != nil {
			return err
		}
		if existing != nil {
			if existing.RequestFingerprint == fp {
				runID = existing.ID
				reused = true
				return nil
			}
			e := apperr.New(apperr.CodeRequestConflict, "chat.request_conflict")
			e.RequestID = reqID
			return e
		}

		// 2. Single active run per conversation.
		active, err := tx.Runs().FindActiveByConversation(ctx, convID)
		if err != nil {
			return err
		}
		if active != nil {
			e := apperr.New(apperr.CodeRunBusy, "chat.run_busy")
			e.RunID = active.ID
			return e
		}

		// 3. Optimistic selection revision check.
		conv, err := tx.Conversations().Get(ctx, convID)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return apperr.New(apperr.CodeStorageUnavailable, "chat.conversation_not_found")
			}
			return err
		}
		if conv.SelectionRevision != in.ExpectedRevision {
			return apperr.New(apperr.CodeStaleSelection, "chat.stale_selection")
		}

		bot, err := tx.Bots().Get(ctx, conv.BotID)
		if err != nil {
			return err
		}
		botRecord = bot

		msgs, err := tx.Messages().ListByConversation(ctx, convID)
		if err != nil {
			return err
		}
		var maxPos int64
		byID := make(map[string]storage.Message, len(msgs))
		for _, msg := range msgs {
			byID[msg.ID] = msg
			if msg.Position > maxPos {
				maxPos = msg.Position
			}
		}
		nextPos := maxPos + 1
		if conv.NextPosition > nextPos {
			nextPos = conv.NextPosition
		}

		var (
			inputMsgID    string
			previousRunID *string
		)
		convRevision = conv.SelectionRevision

		switch in.Intent {
		case IntentSend:
			content := strings.TrimSpace(in.Content)
			if content == "" {
				return apperr.New(apperr.CodeStorageUnavailable, "chat.empty_message")
			}
			userMsg := storage.Message{
				ID:              "msg_" + uuid.NewString(),
				ConversationID:  convID,
				ParentMessageID: conv.ActiveLeafMessageID,
				Role:            storage.RoleUser,
				Position:        nextPos,
				CompletionState: storage.CompletionComplete,
				Parts: []storage.MessagePart{
					{Ordinal: 0, Kind: storage.PartKindText, Content: content},
				},
				CreatedAt: time.Now().UTC(),
			}
			if err := tx.Messages().Create(ctx, userMsg); err != nil {
				return err
			}
			if conv.ActiveLeafMessageID != nil {
				if err := tx.Messages().UpdateLastSelectedChild(ctx, *conv.ActiveLeafMessageID, userMsg.ID); err != nil {
					return err
				}
			}
			newRev, err := tx.Conversations().UpdateSelection(ctx, convID, &userMsg.ID, conv.SelectionRevision)
			if err != nil {
				return err
			}
			convRevision = newRev
			inputMsgID = userMsg.ID

		case IntentEditSend:
			content := strings.TrimSpace(in.Content)
			targetID := strings.TrimSpace(in.TargetMessageID)
			if content == "" || targetID == "" {
				return apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_edit_request")
			}
			target, ok := byID[targetID]
			if !ok || target.Role != storage.RoleUser {
				return apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
			}
			userMsg := storage.Message{
				ID:              "msg_" + uuid.NewString(),
				ConversationID:  convID,
				ParentMessageID: target.ParentMessageID,
				Role:            storage.RoleUser,
				Position:        nextPos,
				CompletionState: storage.CompletionComplete,
				Parts: []storage.MessagePart{
					{Ordinal: 0, Kind: storage.PartKindText, Content: content},
				},
				CreatedAt: time.Now().UTC(),
			}
			if err := tx.Messages().Create(ctx, userMsg); err != nil {
				return err
			}
			if target.ParentMessageID != nil {
				if err := tx.Messages().UpdateLastSelectedChild(ctx, *target.ParentMessageID, userMsg.ID); err != nil {
					return err
				}
			}
			newRev, err := tx.Conversations().UpdateSelection(ctx, convID, &userMsg.ID, conv.SelectionRevision)
			if err != nil {
				return err
			}
			convRevision = newRev
			inputMsgID = userMsg.ID

		case IntentRegenerate:
			targetID := strings.TrimSpace(in.TargetMessageID)
			target, ok := byID[targetID]
			if !ok {
				return apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
			}
			if target.Role == storage.RoleAssistant {
				if target.ParentMessageID == nil {
					return apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
				}
				inputMsgID = *target.ParentMessageID
				previousRunID = target.ProducingRunID
			} else if target.Role == storage.RoleUser {
				inputMsgID = target.ID
			} else {
				return apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_regenerate_target")
			}
		default:
			return apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_run_intent")
		}

		runID = "run_" + uuid.NewString()
		now := time.Now().UTC()
		runRecord = storage.Run{
			ID:                 runID,
			ConversationID:     convID,
			InputMessageID:     inputMsgID,
			ClientRequestID:    reqID,
			RequestFingerprint: fp,
			BotID:              bot.ID,
			BotRevision:        bot.Revision,
			Trigger:            in.Trigger,
			ProviderID:         providerID,
			ModelID:            modelID,
			CapabilityRevision: modelSpec.CapabilityRevision,
			Status:             storage.RunStatusQueued,
			LastSeq:            1,
			PreviousRunID:      previousRunID,
			CreatedAt:          now,
		}
		if err := tx.Runs().Create(ctx, runRecord); err != nil {
			return err
		}
		startPayload, _ := json.Marshal(map[string]any{
			"conversationId":    convID,
			"inputMessageId":    inputMsgID,
			"selectionRevision": convRevision,
		})
		if err := tx.Runs().AppendEvent(ctx, storage.RunEvent{
			RunID:     runID,
			Seq:       1,
			Kind:      storage.EventRunStarted,
			Payload:   startPayload,
			CreatedAt: now,
		}); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	if reused {
		return runID, nil
	}

	runCtx, cancel := context.WithCancel(context.Background())
	ar := newActiveRun(cancel)
	m.mu.Lock()
	if m.shuttingDown {
		// The transaction has committed. Settle the queued run instead of orphaning it.
		m.mu.Unlock()
		cancel()
		_, err := m.CancelRun(context.Background(), runID)
		return runID, err
	}
	m.active[runID] = ar
	m.wg.Add(1)
	m.mu.Unlock()

	go func() {
		defer m.wg.Done()
		defer func() {
			cancel()
			ar.finish()
			m.mu.Lock()
			delete(m.active, runID)
			m.mu.Unlock()
		}()
		m.executeRun(runCtx, ar, runRecord, botRecord, adapter, modelSpec)
	}()

	return runID, nil
}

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

	reg, _, _, maxToolSteps := m.getToolRuntime()
	var allowedTools []provider.ToolDefinition
	if reg != nil && modelSpec.Capabilities.ToolCalls {
		allowedTools = reg.Definitions()
	}

	effectiveBot := bot
	var extraSections []string
	if strings.TrimSpace(bot.Instructions) != "" {
		extraSections = append(extraSections, strings.TrimSpace(bot.Instructions))
	}
	if mems, err := m.store.Memories().ListByBot(bg, bot.ID); err == nil && len(mems) > 0 {
		var sb strings.Builder
		sb.WriteString("Remembered workspace notes:")
		for _, mem := range mems {
			sb.WriteString("\n- ")
			sb.WriteString(mem.Content)
		}
		extraSections = append(extraSections, sb.String())
	}
	if atts, err := m.store.Attachments().ListByConversation(bg, run.ConversationID); err == nil && len(atts) > 0 {
		// Budget managed attachment content against the actual model window (0.1.4).
		inputCapTokens := modelSpec.Capabilities.ContextWindow - modelSpec.Capabilities.MaxOutputTokens - defaultSafetyMarginTokens
		if inputCapTokens < 64 {
			inputCapTokens = modelSpec.Capabilities.ContextWindow - modelSpec.Capabilities.MaxOutputTokens
		}
		if inputCapTokens < 64 {
			inputCapTokens = 64
		}
		// Reserve up to half of input token capacity (~2 bytes per token conservatively) for attachments.
		totalAttachBudgetBytes := inputCapTokens * 2
		matching := make([]storage.Attachment, 0, len(atts))
		for _, att := range atts {
			if att.BotID == bot.ID {
				matching = append(matching, att)
			}
		}
		if len(matching) > 0 {
			perFileBudget := totalAttachBudgetBytes / len(matching)
			if perFileBudget < 128 {
				perFileBudget = 128
			}
			var sb strings.Builder
			sb.WriteString("Attached workspace files:")
			for _, att := range matching {
				body := att.Excerpt
				totalBytes := int(att.SizeBytes)
				if att.StoragePath != "" {
					if raw, readErr := os.ReadFile(att.StoragePath); readErr == nil {
						body = strings.TrimSpace(string(raw))
						totalBytes = len(body)
					}
				}
				if totalBytes < len(body) {
					totalBytes = len(body)
				}
				included, truncated, omitted := storage.TruncateUTF8(body, perFileBudget)
				if !truncated && totalBytes > len(included) {
					omitted = totalBytes - len(included)
					truncated = omitted > 0
				}
				sb.WriteString("\n- ")
				sb.WriteString(att.Name)
				if truncated {
					fmt.Fprintf(&sb, " [included: %d of %d bytes; %d bytes omitted]", len(included), totalBytes, omitted)
				} else {
					fmt.Fprintf(&sb, " [included: %d of %d bytes]", len(included), totalBytes)
				}
				if strings.TrimSpace(included) != "" {
					sb.WriteString(": ")
					sb.WriteString(included)
				}
			}
			extraSections = append(extraSections, sb.String())
		}
	}
	effectiveBot.Instructions = strings.Join(extraSections, "\n\n")

	builder := &DefaultContextBuilder{Estimate: adapter.EstimateTokens}
	req, err := builder.Build(runCtx, ContextInput{
		RequestID:    run.ID,
		Bot:          effectiveBot,
		Model:        modelSpec,
		Branch:       branch,
		AllowedTools: allowedTools,
	})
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

		if runBlocked || outcome.Err != nil || outcome.StopReason != "tool_calls" || len(stepExchanges) == 0 {
			break
		}
		if step >= maxToolSteps {
			// Stop within the configured step budget without sending an over-budget request.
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

type runSubscription struct {
	events chan storage.RunEvent
	cancel context.CancelFunc
}

func (s *runSubscription) Events() <-chan storage.RunEvent { return s.events }
func (s *runSubscription) Close()                          { s.cancel() }

func (m *Manager) WatchRun(subCtx context.Context, runID string, afterSeq int64) (Subscription, error) {
	run, err := m.store.Runs().Get(subCtx, runID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, apperr.New(apperr.CodeStorageUnavailable, "run.not_found")
		}
		return nil, err
	}

	// Register live subscriber BEFORE reading committed events so no gap can occur.
	liveCh := make(chan storage.RunEvent, 32)
	m.mu.Lock()
	ar := m.active[runID]
	attached := ar != nil && ar.addSub(liveCh)
	m.mu.Unlock()

	committed, err := m.store.Runs().ListEventsAfter(subCtx, runID, afterSeq)
	if err != nil {
		if attached && ar != nil {
			ar.removeSub(liveCh)
		}
		return nil, err
	}

	ctx, cancel := context.WithCancel(subCtx)
	out := make(chan storage.RunEvent, 32)

	go func() {
		defer close(out)
		defer func() {
			if attached && ar != nil {
				ar.removeSub(liveCh)
			}
		}()

		lastSeq := afterSeq
		for _, ev := range committed {
			if ev.Seq <= lastSeq {
				continue
			}
			select {
			case out <- ev:
				lastSeq = ev.Seq
			case <-ctx.Done():
				return
			}
			if isTerminalEvent(ev.Kind) {
				return
			}
		}

		if run.Status.IsTerminal() || !attached {
			return
		}

		for {
			select {
			case <-ctx.Done():
				return
			case ev, ok := <-liveCh:
				if !ok {
					return
				}
				if ev.Seq <= lastSeq {
					continue
				}
				select {
				case out <- ev:
					lastSeq = ev.Seq
				case <-ctx.Done():
					return
				}
				if isTerminalEvent(ev.Kind) {
					return
				}
			}
		}
	}()

	return &runSubscription{events: out, cancel: cancel}, nil
}

func isTerminalEvent(kind storage.RunEventKind) bool {
	switch kind {
	case storage.EventRunCompleted, storage.EventRunFailed, storage.EventRunCancelled, storage.EventRunInterrupted:
		return true
	default:
		return false
	}
}

func (m *Manager) CancelRun(ctx context.Context, runID string) (storage.RunStatus, error) {
	run, err := m.store.Runs().Get(ctx, runID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", apperr.New(apperr.CodeStorageUnavailable, "run.not_found")
		}
		return "", err
	}
	if run.Status.IsTerminal() {
		return run.Status, nil
	}

	m.mu.Lock()
	ar := m.active[runID]
	m.mu.Unlock()
	if ar != nil {
		ar.cancel()
		return storage.RunStatusCancelled, nil
	}

	// If queued without an active worker, transition directly to cancelled.
	if CanTransition(run.Status, storage.RunStatusCancelled) {
		code := string(apperr.CodeRunCancelled)
		_ = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
			if err := tx.Runs().UpdateStatus(ctx, runID, run.Status, storage.RunStatusCancelled, &code); err != nil {
				return err
			}
			payload, _ := json.Marshal(map[string]any{"status": storage.RunStatusCancelled})
			return tx.Runs().AppendEvent(ctx, storage.RunEvent{
				RunID:     runID,
				Seq:       run.LastSeq + 1,
				Kind:      storage.EventRunCancelled,
				Payload:   payload,
				CreatedAt: time.Now().UTC(),
			})
		})
	}
	updated, err := m.store.Runs().Get(ctx, runID)
	if err != nil {
		return "", err
	}
	return updated.Status, nil
}

func (m *Manager) RecoverInterrupted(ctx context.Context) error {
	activeRuns, err := m.store.Runs().ListActive(ctx)
	if err != nil {
		return err
	}
	code := string(apperr.CodeRunInterrupted)
	for _, run := range activeRuns {
		if !CanTransition(run.Status, storage.RunStatusInterrupted) {
			continue
		}
		err := m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
			if err := tx.Runs().UpdateStatus(ctx, run.ID, run.Status, storage.RunStatusInterrupted, &code); err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					return nil
				}
				return err
			}
			msgs, err := tx.Messages().ListByConversation(ctx, run.ConversationID)
			if err != nil {
				return err
			}
			for _, msg := range msgs {
				if msg.ProducingRunID != nil && *msg.ProducingRunID == run.ID && msg.CompletionState == storage.CompletionPending {
					if err := tx.Messages().UpdateCompletionState(ctx, msg.ID, storage.CompletionInterrupted); err != nil {
						return err
					}
				}
			}
			payload, _ := json.Marshal(map[string]any{"status": storage.RunStatusInterrupted})
			return tx.Runs().AppendEvent(ctx, storage.RunEvent{
				RunID:     run.ID,
				Seq:       run.LastSeq + 1,
				Kind:      storage.EventRunInterrupted,
				Payload:   payload,
				CreatedAt: time.Now().UTC(),
			})
		})
		if err != nil {
			return err
		}
	}
	return nil
}
