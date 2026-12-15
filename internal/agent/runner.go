package agent

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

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
	if in.WebScope != "" {
		parts = append(parts, in.WebScope)
	}
	for _, p := range parts {
		h.Write([]byte(p))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

func normalizeStartRunInput(in StartRunInput) (StartRunInput, error) {
	in.ClientRequestID = strings.TrimSpace(in.ClientRequestID)
	in.ConversationID = strings.TrimSpace(in.ConversationID)
	in.ProviderID = strings.TrimSpace(in.ProviderID)
	in.ModelID = strings.TrimSpace(in.ModelID)
	if in.ClientRequestID == "" || in.ConversationID == "" || in.ProviderID == "" || in.ModelID == "" {
		return StartRunInput{}, apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_run_request")
	}
	if in.Intent == "" {
		in.Intent = IntentSend
	}
	if in.Trigger == "" {
		in.Trigger = storage.TriggerInteractive
	}
	if in.WebScope != "" && (in.Trigger != storage.TriggerInteractive || (in.WebScope != "search" && in.WebScope != "web")) {
		return StartRunInput{}, apperr.New(apperr.CodeToolDenied, "permissions.invalid_scope")
	}
	return in, nil
}

func appendUserMessageTx(
	ctx context.Context,
	tx storage.Tx,
	conv storage.Conversation,
	parentID *string,
	nextPos int64,
	content string,
) (string, int64, error) {
	userMsg := storage.Message{
		ID:              "msg_" + uuid.NewString(),
		ConversationID:  conv.ID,
		ParentMessageID: parentID,
		Role:            storage.RoleUser,
		Position:        nextPos,
		CompletionState: storage.CompletionComplete,
		Parts: []storage.MessagePart{
			{Ordinal: 0, Kind: storage.PartKindText, Content: content},
		},
		CreatedAt: time.Now().UTC(),
	}
	if err := tx.Messages().Create(ctx, userMsg); err != nil {
		return "", 0, err
	}
	if parentID != nil {
		if err := tx.Messages().UpdateLastSelectedChild(ctx, *parentID, userMsg.ID); err != nil {
			return "", 0, err
		}
	}
	newRev, err := tx.Conversations().UpdateSelection(ctx, conv.ID, &userMsg.ID, conv.SelectionRevision)
	if err != nil {
		return "", 0, err
	}
	return userMsg.ID, newRev, nil
}

func resolveInputMessageTx(
	ctx context.Context,
	tx storage.Tx,
	conv storage.Conversation,
	msgs []storage.Message,
	in StartRunInput,
) (inputMsgID string, previousRunID *string, convRevision int64, err error) {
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
	convRevision = conv.SelectionRevision

	switch in.Intent {
	case IntentSend:
		content := strings.TrimSpace(in.Content)
		if content == "" {
			return "", nil, 0, apperr.New(apperr.CodeStorageUnavailable, "chat.empty_message")
		}
		inputMsgID, convRevision, err = appendUserMessageTx(ctx, tx, conv, conv.ActiveLeafMessageID, nextPos, content)
		return inputMsgID, nil, convRevision, err

	case IntentEditSend:
		content := strings.TrimSpace(in.Content)
		targetID := strings.TrimSpace(in.TargetMessageID)
		if content == "" || targetID == "" {
			return "", nil, 0, apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_edit_request")
		}
		target, ok := byID[targetID]
		if !ok || target.Role != storage.RoleUser {
			return "", nil, 0, apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
		}
		inputMsgID, convRevision, err = appendUserMessageTx(ctx, tx, conv, target.ParentMessageID, nextPos, content)
		return inputMsgID, nil, convRevision, err

	case IntentRegenerate:
		targetID := strings.TrimSpace(in.TargetMessageID)
		target, ok := byID[targetID]
		if !ok {
			return "", nil, 0, apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
		}
		switch target.Role {
		case storage.RoleAssistant:
			if target.ParentMessageID == nil {
				return "", nil, 0, apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
			}
			return *target.ParentMessageID, target.ProducingRunID, convRevision, nil
		case storage.RoleUser:
			return target.ID, nil, convRevision, nil
		default:
			return "", nil, 0, apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_regenerate_target")
		}

	default:
		return "", nil, 0, apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_run_intent")
	}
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

	in, err := normalizeStartRunInput(in)
	if err != nil {
		return "", err
	}
	adapter, ok := m.getAdapter(in.ProviderID)
	if !ok {
		return "", apperr.New(apperr.CodeProviderUnavailable, "provider.not_configured")
	}
	modelSpec, err := adapter.ResolveModel(ctx, in.ModelID)
	if err != nil {
		return "", err
	}

	fp := requestFingerprint(in)
	var (
		runID     string
		reused    bool
		runRecord storage.Run
		botRecord storage.Bot
	)

	err = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		// 1. Idempotency check BEFORE busy or revision checks.
		existing, err := tx.Runs().FindByClientRequest(ctx, in.ClientRequestID)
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
			e.RequestID = in.ClientRequestID
			return e
		}

		// 2. Single active run per conversation.
		active, err := tx.Runs().FindActiveByConversation(ctx, in.ConversationID)
		if err != nil {
			return err
		}
		if active != nil {
			e := apperr.New(apperr.CodeRunBusy, "chat.run_busy")
			e.RunID = active.ID
			return e
		}

		// 3. Optimistic selection revision check.
		conv, err := tx.Conversations().Get(ctx, in.ConversationID)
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

		msgs, err := tx.Messages().ListByConversation(ctx, in.ConversationID)
		if err != nil {
			return err
		}
		inputMsgID, previousRunID, convRevision, err := resolveInputMessageTx(ctx, tx, conv, msgs, in)
		if err != nil {
			return err
		}

		runID = "run_" + uuid.NewString()
		now := time.Now().UTC()
		runRecord = storage.Run{
			ID:                 runID,
			ConversationID:     in.ConversationID,
			InputMessageID:     inputMsgID,
			ClientRequestID:    in.ClientRequestID,
			RequestFingerprint: fp,
			BotID:              bot.ID,
			BotRevision:        bot.Revision,
			Trigger:            in.Trigger,
			ProviderID:         in.ProviderID,
			ModelID:            in.ModelID,
			CapabilityRevision: modelSpec.CapabilityRevision,
			Status:             storage.RunStatusQueued,
			LastSeq:            1,
			PreviousRunID:      previousRunID,
			CreatedAt:          now,
		}
		if err := tx.Runs().Create(ctx, runRecord); err != nil {
			return err
		}
		if in.Trigger == storage.TriggerInteractive && in.Intent == IntentSend {
			if err := tx.Conversations().ClearAcceptedDraft(ctx, in.ConversationID, strings.TrimSpace(in.Content)); err != nil {
				return err
			}
		}
		startPayload, _ := json.Marshal(map[string]any{
			"conversationId":    in.ConversationID,
			"inputMessageId":    inputMsgID,
			"selectionRevision": convRevision,
			"webScope":          in.WebScope,
		})
		return tx.Runs().AppendEvent(ctx, storage.RunEvent{
			RunID:     runID,
			Seq:       1,
			Kind:      storage.EventRunStarted,
			Payload:   startPayload,
			CreatedAt: now,
		})
	})
	if err != nil {
		return "", err
	}
	if reused {
		return runID, nil
	}

	return m.launchRunWorker(runRecord, botRecord, adapter, modelSpec, in.WebScope)
}

func (m *Manager) launchRunWorker(
	runRecord storage.Run,
	botRecord storage.Bot,
	adapter provider.Adapter,
	modelSpec provider.ModelSpec,
	webScope string,
) (string, error) {
	runID := runRecord.ID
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
		if webScope != "" && modelSpec.Capabilities.ToolCalls {
			_, eval, _, _ := m.getToolRuntime()
			caps := []tools.Capability{tools.CapWebSearch}
			if webScope == "web" {
				caps = append(caps, tools.CapFetchContent)
			}
			if eval == nil || eval.ResolveApproval(runCtx, permissions.ResolveInput{
				RunID:        runID,
				BotID:        runRecord.BotID,
				Trigger:      storage.TriggerInteractive,
				Capabilities: caps,
				Choice:       permissions.ChoiceAllowRun,
			}) != nil {
				m.finishRun(context.Background(), ar, runID, "", storage.RunStatusQueued, storage.RunStatusFailed, storage.EventRunFailed, apperr.CodeToolDenied, 2)
				return
			}
		}
		m.executeRun(runCtx, ar, runRecord, botRecord, adapter, modelSpec)
	}()

	return runID, nil
}
