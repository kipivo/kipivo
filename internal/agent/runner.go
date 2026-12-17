package agent

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync"
	"time"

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
	drafts            turnDrafts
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
		m.drafts.mu.Lock()
		clear(m.drafts.byConversation)
		m.drafts.mu.Unlock()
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

func (m *Manager) StartRun(ctx context.Context, in StartRunInput) (string, error) {
	return m.startRun(ctx, in, nil)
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
	scope := requestScope{child: job != nil}
	if !scope.child && (in.Composer || in.ScheduleTimezone != "") && in.plainSend() {
		scope, err = m.proposalScope(modelSpec, in.Composer, in.ScheduleTimezone)
		if err != nil {
			return "", err
		}
	}
	if in.ScheduleTimezone != "" && !scope.Proposals.Schedule {
		return "", apperr.New(apperr.CodeUnsupportedCapability, "schedule.tools_required")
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

	if admitter.skill.Name != "" || admitter.address != nil {
		scope = requestScope{child: job != nil}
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
		scope:         scope,
		inputRevision: admitter.inputRevision,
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
	inputRevision int64
	scope         requestScope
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
		m.executeRun(launch, ar)
	}()

	return runID, nil
}
