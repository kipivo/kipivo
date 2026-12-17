package agent

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

const (
	defaultApprovalTimeout = 2 * time.Minute
)

// Manager implements RunManager backed by a local storage.Store and provider adapters.
type Manager struct {
	disablePlanTasks  bool
	disableTaskResume bool
	openRunWorker     func(context.Context) (*piworker.Session, error)
	standby           piworker.Standby
	pool              *callPool
	extraTools        func(context.Context, string) ([]tools.ToolSpec, error)
	store             storage.Store
	adapters          map[string]provider.Adapter

	mu      sync.Mutex
	active  map[string]*activeRun
	onEvent func(storage.RunEvent)

	toolRegistry     *tools.Registry
	evaluator        *permissions.Evaluator
	toolExecutor     tools.Executor
	maxToolSteps     int
	approvalTimeout  time.Duration
	now              func() time.Time
	shuttingDown     bool
	recovering       bool
	admissions       int
	admissionChanged chan struct{}
	wg               sync.WaitGroup
}

// SetBotTools installs a per-Bot catalog before accepting runs.
func (m *Manager) SetBotTools(fn func(context.Context, string) ([]tools.ToolSpec, error)) {
	m.extraTools = fn
}
func (m *Manager) registryFor(ctx context.Context, bot, runID string, base *tools.Registry, trigger storage.RunTrigger) (*tools.Registry, error) {
	if base == nil {
		return nil, nil
	}
	if m.extraTools != nil {
		specs, err := m.extraTools(ctx, bot)
		if err != nil {
			return nil, err
		}
		base = base.With(specs)
	}
	if trigger == storage.TriggerInteractive {
		list, err := m.store.Skills().List(ctx, bot)
		if err != nil {
			return nil, err
		}
		var readers []tools.ToolSpec
		for _, info := range list {
			if info.Enabled && info.Automatic && !info.ManualOnly && !info.Template {
				readers = append(readers, skillReader(m.store.Skills(), bot, info))
			}
		}
		base = base.With(readers)
		peers, err := m.partnerTools(ctx, bot, runID)
		if err != nil {
			return nil, err
		}
		base = base.With(peers)
	}
	return base, nil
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

// WarmWorker prepares a single use worker for an interactive workspace.
func (m *Manager) WarmWorker() { m.standby.Warm() }

// Shutdown stops accepting new runs, cancels all active runs (including waiting approvals),
// and waits for workers to commit terminal states before returning.
func (m *Manager) Shutdown(ctx context.Context) error {
	m.mu.Lock()
	m.shuttingDown = true
	runs := make([]*activeRun, 0, len(m.active))
	for _, ar := range m.active {
		runs = append(runs, ar)
	}
	m.mu.Unlock()

	for _, ar := range runs {
		ar.requestCancel()
	}

	done := make(chan struct{})
	go func() {
		m.standby.Close()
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
	return m.toolRegistry, m.evaluator, m.toolExecutor, max(0, m.maxToolSteps)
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
	return ar.resolvePending(callID, m.currentTime(), approvalResolution{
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
		ar.broadcast()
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
	m := &Manager{
		disablePlanTasks:  os.Getenv("KIPIVO_DISABLE_PLAN_TASKS") == "1",
		disableTaskResume: os.Getenv("KIPIVO_DISABLE_TASK_RESUME") == "1",
		pool:              newPool(),
		store:             store,
		adapters:          byID,
		active:            make(map[string]*activeRun),
	}
	m.openRunWorker = func(ctx context.Context) (*piworker.Session, error) {
		w, err := m.standby.Open(ctx)
		if err != nil {
			return nil, policyError(ctx, err)
		}
		return w, nil
	}
	return m
}

// Wait blocks until all in-flight background runs have settled (useful in tests and shutdown).
func (m *Manager) Wait() {
	m.wg.Wait()
}

func requestFingerprint(in StartRunInput) (string, error) {
	if in.scheduled != nil {
		return "scheduled-v1:" + in.scheduled.occurrence + ":" + in.scheduled.def.ConfigHash, nil
	}
	if in.detachedBot != "" {
		// The new conversation ID is an output, not part of the submitted intent.
		data, err := json.Marshal([]any{in.detachedBot, in.ProviderID, in.ModelID, in.Content, in.TokenLimit})
		if err != nil {
			return "", err
		}
		sum := sha256.Sum256(data)
		return detachedFingerprint + hex.EncodeToString(sum[:]), nil
	}
	h := sha256.New()
	parts := []string{
		strings.TrimSpace(in.ConversationID),
		string(in.Intent),
		strings.TrimSpace(in.TargetMessageID),
		strings.TrimSpace(in.Content),
		strings.TrimSpace(in.ProviderID),
		strings.TrimSpace(in.ModelID),
	}
	if in.Work != nil || in.TokenLimit != 0 {
		data, err := json.Marshal([]any{in.TokenLimit, in.Work})
		if err != nil {
			return "", apperr.New(apperr.CodeUnsupportedCapability, "work.invalid")
		}
		parts = append(parts, string(data))
	}
	if in.WebScope != "" {
		parts = append(parts, in.WebScope)
	}
	for _, p := range parts {
		h.Write([]byte(p))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil)), nil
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
	if in.Trigger != storage.TriggerInteractive && in.Trigger != storage.TriggerScheduled {
		return StartRunInput{}, apperr.New(apperr.CodeToolDenied, "permissions.invalid_scope")
	}
	if in.WebScope != "" && (in.Trigger != storage.TriggerInteractive || (in.WebScope != "search" && in.WebScope != "web")) {
		return StartRunInput{}, apperr.New(apperr.CodeToolDenied, "permissions.invalid_scope")
	}
	if in.TokenLimit < 0 || in.TokenLimit > 100000000 || (in.Work != nil && (in.Trigger != storage.TriggerInteractive || in.WebScope != "" || in.Intent != IntentSend || !in.Work.valid(in))) {
		return in, apperr.New(apperr.CodeUnsupportedCapability, "work.invalid")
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
	return m.startRun(ctx, in, nil)
}

var errNeedSkillPolicy = errors.New("resolve skill before admission")

type runAdmitter struct {
	task      *planExecution
	in        StartRunInput
	job       *delegatedJob
	fp        string
	modelSpec provider.ModelSpec
	worker    *piworker.Session
	catalog   skills.Catalog
	skill     skills.Selection

	runID      string
	reused     bool
	runRecord  storage.Run
	startEvent storage.RunEvent
	botRecord  storage.Bot
	address    *addressPlan
	work       *workPlan
}

func (a *runAdmitter) checkIdempotency(ctx context.Context, tx storage.Tx) (bool, error) {
	existing, err := tx.Runs().FindByClientRequest(ctx, a.in.ClientRequestID)
	if err != nil || existing == nil {
		return false, err
	}
	if a.job != nil {
		return false, unavailable()
	}
	// Trigger is stored alongside the legacy fingerprint. Compare both
	// without invalidating scheduled retries created by older builds.
	if existing.Trigger == a.in.Trigger && existing.RequestFingerprint == a.fp {
		a.runID = existing.ID
		a.reused = true
		return true, nil
	}
	e := apperr.New(apperr.CodeRequestConflict, "chat.request_conflict")
	e.RequestID = a.in.ClientRequestID
	return false, e
}

func (a *runAdmitter) loadConversationAndBot(ctx context.Context, tx storage.Tx) (storage.Conversation, []storage.Message, error) {
	if a.job != nil {
		if err := a.job.prepare(ctx, tx, a.in.ConversationID); err != nil {
			return storage.Conversation{}, nil, err
		}
	}
	active, err := tx.Runs().FindActiveByConversation(ctx, a.in.ConversationID)
	if err != nil {
		return storage.Conversation{}, nil, err
	}
	if active != nil {
		e := apperr.New(apperr.CodeRunBusy, "chat.run_busy")
		e.RunID = active.ID
		return storage.Conversation{}, nil, e
	}
	conv, err := tx.Conversations().Get(ctx, a.in.ConversationID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return storage.Conversation{}, nil, apperr.New(apperr.CodeStorageUnavailable, "chat.conversation_not_found")
		}
		return storage.Conversation{}, nil, err
	}
	if conv.SelectionRevision != a.in.ExpectedRevision {
		return storage.Conversation{}, nil, apperr.New(apperr.CodeStaleSelection, "chat.stale_selection")
	}
	bot, err := tx.Bots().Get(ctx, conv.BotID)
	if err != nil {
		return storage.Conversation{}, nil, err
	}
	a.botRecord = bot
	msgs, err := tx.Messages().ListByConversation(ctx, a.in.ConversationID)
	if err != nil {
		return storage.Conversation{}, nil, err
	}
	return conv, msgs, nil
}

func (a *runAdmitter) resolveTurnFeatures(ctx context.Context, tx storage.Tx, conv storage.Conversation, inputText string) error {
	var err error
	// Only an interactive user's own input can address other conversations.
	if a.job == nil && a.in.Trigger == storage.TriggerInteractive {
		a.address, err = parseAddress(ctx, tx, conv, inputText)
		if err != nil {
			return err
		}
	}
	if a.in.Work != nil {
		if a.address != nil {
			return unavailable()
		}
		a.work, err = loadWork(ctx, tx, a.in)
		if err != nil {
			return err
		}
	}
	// Peer-generated text cannot invoke a manual slash command or template.
	if a.job == nil && a.address == nil && a.work == nil {
		current, e := tx.Skills().Catalog(ctx, a.botRecord.ID, inputText, a.in.Trigger == storage.TriggerScheduled)
		if e != nil {
			return e
		}
		if a.worker != nil {
			if !a.catalog.Same(current) {
				return apperr.New(apperr.CodeContextChanged, "context.source_removed")
			}
		} else if current.NeedsPolicy() {
			a.catalog = current
			return errNeedSkillPolicy
		}
	}
	return nil
}

func (a *runAdmitter) persistRun(ctx context.Context, tx storage.Tx, inputMsgID string, previousRunID *string, convRevision int64) error {
	if a.skill.Name != "" {
		a.botRecord.Instructions = strings.TrimSpace(a.botRecord.Instructions + "\n\n" + a.skill.Instructions)
	}
	a.runID = "run_" + uuid.NewString()
	now := time.Now().UTC()
	a.runRecord = storage.Run{
		ID:                 a.runID,
		ConversationID:     a.in.ConversationID,
		InputMessageID:     inputMsgID,
		ClientRequestID:    a.in.ClientRequestID,
		RequestFingerprint: a.fp,
		BotID:              a.botRecord.ID,
		BotRevision:        a.botRecord.Revision,
		Trigger:            a.in.Trigger,
		ProviderID:         a.in.ProviderID,
		ModelID:            a.in.ModelID,
		CapabilityRevision: a.modelSpec.CapabilityRevision,
		Status:             storage.RunStatusQueued,
		LastSeq:            1,
		PreviousRunID:      previousRunID,
		CreatedAt:          now,
	}
	if err := tx.Runs().Create(ctx, a.runRecord); err != nil {
		return err
	}
	if a.job != nil {
		if err := tx.Bots().LinkDelegation(ctx, a.job.parent.run.ID, a.job.callID, a.runID); err != nil {
			return err
		}
	}
	if a.job == nil && a.in.Trigger == storage.TriggerInteractive && a.in.Intent == IntentSend {
		if err := tx.Conversations().ClearAcceptedDraft(ctx, a.in.ConversationID, strings.TrimSpace(a.in.Content)); err != nil {
			return err
		}
	}
	// An explicitly addressed turn does not use the sender's web grant.
	if a.address != nil && len(a.address.recipients) > 0 {
		a.in.WebScope = ""
	}
	fields := map[string]any{
		"conversationId":    a.in.ConversationID,
		"inputMessageId":    inputMsgID,
		"selectionRevision": convRevision,
		"webScope":          a.in.WebScope,
		"skill":             a.skill,
	}
	if a.task != nil {
		if err := a.persistTask(ctx, tx, convRevision); err != nil {
			return err
		}
		fields["taskId"] = a.task.attempt.TaskID
		fields["attemptNo"] = a.task.attempt.Number
		fields["sourceRunId"] = previousRunID
	}
	startPayload, err := json.Marshal(fields)
	if err != nil {
		return err
	}
	a.startEvent = storage.RunEvent{
		RunID:     a.runID,
		Seq:       1,
		Kind:      storage.EventRunStarted,
		Payload:   startPayload,
		CreatedAt: now,
	}
	return tx.Runs().AppendEvent(ctx, a.startEvent)
}

func (a *runAdmitter) admit(ctx context.Context, tx storage.Tx) error {
	if reused, err := a.checkIdempotency(ctx, tx); err != nil || reused {
		return err
	}
	if a.in.scheduled != nil {
		if err := a.in.scheduled.admit(ctx, tx, a.modelSpec); err != nil {
			return err
		}
	}
	if a.in.detachedBot != "" {
		if _, err := tx.Bots().Get(ctx, a.in.detachedBot); err != nil {
			return err
		}
		if err := tx.Conversations().Create(ctx, storage.Conversation{ID: a.in.ConversationID, Title: "CLI", BotID: a.in.detachedBot, SelectionRevision: 1, NextPosition: 1}); err != nil {
			return err
		}
	}
	conv, msgs, err := a.loadConversationAndBot(ctx, tx)
	if err != nil {
		return err
	}
	// Regeneration is read-only. Delay appending a new user message until
	// after any policy preflight has completed and been revalidated.
	var inputMsgID string
	var previousRunID *string
	var convRevision int64
	inputText := a.in.Content
	if a.in.Intent == IntentRegenerate {
		inputMsgID, previousRunID, convRevision, err = resolveInputMessageTx(ctx, tx, conv, msgs, a.in)
		if err != nil {
			return err
		}
		for _, msg := range msgs {
			if msg.ID == inputMsgID {
				inputText = joinTextParts(msg.Parts)
				break
			}
		}
	}
	if a.in.scheduled == nil {
		if err := a.resolveTurnFeatures(ctx, tx, conv, inputText); err != nil {
			return err
		}
	}
	if a.in.Intent != IntentRegenerate {
		inputMsgID, previousRunID, convRevision, err = resolveInputMessageTx(ctx, tx, conv, msgs, a.in)
		if err != nil {
			return err
		}
	}
	if err := a.persistRun(ctx, tx, inputMsgID, previousRunID, convRevision); err != nil {
		return err
	}
	if j := a.in.scheduled; j != nil {
		return tx.Schedules().LinkExecution(ctx, j.occurrence, conv.ID, a.runID)
	}
	return nil
}

// Cover the interval between accepting a request and registering its worker.
// Startup recovery must never treat a newly committed queue entry as abandoned.
func (m *Manager) beginAdmission() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.shuttingDown {
		return apperr.New(apperr.CodeRunCancelled, "run.shutting_down")
	}
	if m.recovering {
		return apperr.New(apperr.CodeRunBusy, "chat.run_busy")
	}
	m.admissions++
	m.wg.Add(1)
	return nil
}

func (m *Manager) endAdmission() {
	m.mu.Lock()
	m.admissions--
	if m.admissionChanged != nil {
		close(m.admissionChanged)
		m.admissionChanged = nil
	}
	m.mu.Unlock()
	m.wg.Done()
}

// A commit error can arrive after SQLite made the admission durable. Only
// the creator of this exact run may hand it off, never a deduplicated caller.
func (m *Manager) admissionCommitted(a *runAdmitter) bool {
	if a.reused || a.runRecord.ID == "" || a.job != nil {
		return false
	}
	r, err := m.store.Runs().Get(context.Background(), a.runRecord.ID)
	return err == nil && r.ClientRequestID == a.in.ClientRequestID && r.RequestFingerprint == a.fp && r.Trigger == a.in.Trigger
}

func (m *Manager) startRun(ctx context.Context, in StartRunInput, job *delegatedJob) (string, error) {
	if err := m.beginAdmission(); err != nil {
		return "", err
	}
	defer m.endAdmission()

	in, err := normalizeStartRunInput(in)
	if err != nil {
		return "", err
	}
	fp, err := requestFingerprint(in)
	if err != nil {
		return "", err
	}

	isPlan := in.Work != nil && in.Work.Mode == "plan"
	if job == nil {
		// Lost acknowledgements still resolve after the provider is removed or
		// creation is suspended. Recheck in the admission transaction on a miss.
		earlier := runAdmitter{in: in, fp: fp}
		err = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
			_, err := earlier.checkIdempotency(ctx, tx)
			return err
		})
		if err != nil || earlier.reused {
			return earlier.runID, err
		}
		if isPlan && m.disablePlanTasks {
			return "", apperr.New(apperr.CodeUnsupportedCapability, "task.creation_disabled")
		}
	}
	adapter, ok := m.getAdapter(in.ProviderID)
	if !ok {
		return "", apperr.New(apperr.CodeProviderUnavailable, "provider.not_configured")
	}
	modelSpec, err := adapter.ResolveModel(ctx, in.ModelID)
	if err != nil {
		return "", err
	}
	var task *planExecution
	if isPlan {
		task, err = m.resolveTaskTargets(ctx, in.Work.Targets)
		if err != nil {
			return "", err
		}
	}
	// Root runs outlive the originating bridge call. A child belongs to its parent.
	parent := ctx
	if job == nil {
		parent = context.Background()
	}
	runCtx, cancel := context.WithCancel(parent)
	admitter := &runAdmitter{in: in, job: job, fp: fp, modelSpec: modelSpec, task: task}
	handedOff := false
	defer func() {
		if !handedOff {
			cancel()
			if admitter.worker != nil {
				admitter.worker.Close()
			}
		}
	}()

	err = m.store.WithinTx(ctx, admitter.admit)
	if errors.Is(err, errNeedSkillPolicy) {
		// No SQL transaction is held while waiting for the worker. Re-enter
		// admission exactly once, including idempotency and selection checks.
		stop := context.AfterFunc(ctx, cancel)
		admitter.worker, err = m.openRunWorker(runCtx)
		if err == nil {
			admitter.skill, err = m.store.Skills().ResolveWith(ctx, admitter.worker, admitter.catalog)
		}
		stop()
		if err == nil {
			err = m.store.WithinTx(ctx, admitter.admit)
		}
	}
	if err != nil && !m.admissionCommitted(admitter) {
		return "", err
	}
	if admitter.reused {
		return admitter.runID, nil
	}

	resolvedInput := admitter.skill.Request
	if job != nil && job.quote != nil {
		resolvedInput = job.quote.withTask(in.Content)
	}
	handedOff = true
	return m.launchRunWorker(runLaunch{
		ctx:           runCtx,
		cancel:        cancel,
		worker:        admitter.worker,
		run:           admitter.runRecord,
		startEvent:    admitter.startEvent,
		bot:           admitter.botRecord,
		adapter:       adapter,
		modelSpec:     modelSpec,
		webScope:      admitter.in.WebScope,
		resolvedInput: resolvedInput,
		skill:         admitter.skill,
		job:           job,
		address:       admitter.address,
		work:          admitter.work,
		tokenLimit:    in.TokenLimit,
		scheduled:     in.scheduled,
	})
}

type runLaunch struct {
	scheduled     *scheduledJob
	startEvent    storage.RunEvent
	ctx           context.Context
	cancel        context.CancelFunc
	worker        *piworker.Session
	run           storage.Run
	bot           storage.Bot
	adapter       provider.Adapter
	modelSpec     provider.ModelSpec
	webScope      string
	resolvedInput string
	skill         skills.Selection
	job           *delegatedJob
	address       *addressPlan
	work          *workPlan
	tokenLimit    int
}

func (m *Manager) grantWebScope(launch runLaunch) bool {
	if launch.webScope == "" || !launch.modelSpec.Capabilities.ToolCalls {
		return true
	}
	_, eval, _, _ := m.getToolRuntime()
	if eval == nil {
		return false
	}
	caps := []tools.Capability{tools.CapWebSearch}
	if launch.webScope == "web" {
		caps = append(caps, tools.CapFetchContent)
	}
	return eval.ResolveApproval(launch.ctx, permissions.ResolveInput{
		RunID:        launch.run.ID,
		BotID:        launch.run.BotID,
		Trigger:      storage.TriggerInteractive,
		Capabilities: caps,
		Choice:       permissions.ChoiceAllowRun,
	}) == nil
}

func (m *Manager) launchRunWorker(launch runLaunch) (string, error) {
	runID := launch.run.ID
	ar := newActiveRun(launch.cancel)
	ar.team = newTeamPath(launch.run, launch.job)
	ar.work = launch.work
	if launch.job == nil {
		ar.team.budget.tokens.limit = launch.tokenLimit
		if ar.work != nil && ar.work.task != nil {
			ar.team.budget.tokens.spent = ar.work.task.spent
		}
	}
	ar.skillName, ar.skillVersion, ar.skillActivation = launch.skill.Name, launch.skill.Version, launch.skill.Activation
	m.mu.Lock()
	if m.shuttingDown {
		// The transaction has committed. Settle the queued run instead of orphaning it.
		m.mu.Unlock()
		launch.cancel()
		if launch.worker != nil {
			launch.worker.Close()
		}
		_, err := m.CancelRun(context.Background(), runID)
		if launch.job != nil && err == nil {
			err = apperr.New(apperr.CodeRunCancelled, "run.cancelled")
		}
		return runID, err
	}
	m.active[runID] = ar
	m.wg.Add(1)
	m.mu.Unlock()

	go func() {
		defer m.wg.Done()
		if launch.worker != nil {
			defer launch.worker.Close()
		}
		if launch.job != nil {
			defer close(launch.job.done)
		}
		defer func() {
			launch.cancel()
			ar.finish()
			m.mu.Lock()
			delete(m.active, runID)
			m.mu.Unlock()
		}()
		m.emitEvent(ar, launch.startEvent)
		if !m.grantWebScope(launch) {
			m.finishRun(context.Background(), ar, runID, "", storage.RunStatusQueued, storage.RunStatusFailed, storage.EventRunFailed, apperr.CodeToolDenied, 2)
			return
		}
		m.executeRun(launch, ar)
	}()

	return runID, nil
}
