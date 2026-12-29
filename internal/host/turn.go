package host

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"kipivo/internal/agent"
)

// The caller supplies the workspace revision. Go assigns the run ID on admission.
type TurnRequest struct {
	RequestID     string
	Revision      int
	Question      string
	Locale        string
	Patch         bool
	References    []FileReference
	Images        []ImageAttachment
	ActivePath    string
	referenceText string
}

type turn struct {
	requestID, owner string
	ticket           *ticket
	runID            string
	revision         int
	cancel           context.CancelFunc
	steer            func(context.Context, string) (bool, error)
	done             chan struct{}
	job              job
	approved         bool
	history          []Exchange
	references       []FileReference
	patch            bool
	text, prompt     string
}

func (h *Host) Stop(runID string) bool { return h.turns.stop(runID) }

// Steer queues a mid-turn user instruction on the active run so unstarted
// tool calls are deferred and the model redirects immediately.
func (h *Host) Steer(ctx context.Context, runID, text string) (bool, error) {
	trimmed := strings.TrimSpace(text)
	if runID == "" || trimmed == "" || !utf8.ValidString(trimmed) || utf8.RuneCountInString(trimmed) > maxPrompt {
		return false, errInvalid
	}
	return h.turns.steer(ctx, runID, trimmed)
}

func (w *workspace) preparePrompt(input TurnRequest) (string, string, error) {
	text := strings.TrimSpace(input.Question)
	if text == "" || !utf8.ValidString(text) || utf8.RuneCountInString(text) > maxPrompt {
		return "", "", errInvalid
	}
	if !w.folder.valid() {
		return "", "", errProject
	}
	if err := w.room(); err != nil {
		return "", "", err
	}
	if w.sources.label(w.current.Source) == "" {
		return "", "", errConfig
	}
	prompt := text + input.referenceText
	if !input.Patch {
		if utf8.RuneCountInString(prompt) > maxPrompt {
			return "", "", errReferenceLimit
		}
		return text, prompt, nil
	}
	if !w.permissions.canPropose(w.current.Source) {
		return "", "", errAccess
	}
	prompt += patchInstruction
	if utf8.RuneCountInString(prompt) > maxPrompt {
		if input.referenceText != "" {
			return "", "", errReferenceLimit
		}
		return "", "", errInvalid
	}
	return text, prompt, nil
}

// Capture only the selected program, grants and history under the workspace lock.
func (h *Host) captureTurn(input TurnRequest, cancel context.CancelFunc) (*turn, error) {
	w := &h.space
	text, prompt, err := w.preparePrompt(input)
	if err != nil {
		return nil, err
	}
	images, err := sanitizeTurnImages(input.Images)
	if err != nil {
		return nil, err
	}
	source := w.current.Source
	path := input.ActivePath
	if path == "" {
		for _, r := range input.References {
			if r.Side == "" && r.TaskID == "" {
				path = r.Path
				break
			}
		}
	}
	if path != "" && !visibleFileName(path) {
		return nil, errInvalid
	}
	var writeBatch *WriteBatch
	if w.permissions.write {
		writeBatch = newWriteBatch(w.folder)
	}
	// An unverified session may have no usable token. Keep it distinct
	// from a selected local profile when choosing the search route.
	var site issuer
	var token string
	if !h.webSearchDisabled() {
		site, token = h.auth.site, h.auth.token
	}
	return &turn{
		requestID: input.RequestID, owner: h.auth.owner(),
		revision: input.Revision, cancel: cancel, done: make(chan struct{}),
		text: text, prompt: prompt, history: w.current.messages, approved: w.externalApproved,
		references: slices.Clone(input.References), patch: input.Patch,
		job: job{
			runtime: h.runtime, dialogs: h.dialogs,
			program: w.sources.programs[source], folder: w.folder,
			source: source, owner: h.auth.owner(), chatID: w.current.ID,
			accountSite: site, accountToken: token, images: images,
			rights: w.permissions, diff: w.diff, writeBatch: writeBatch,
			instructions: w.settings.CustomInstructions, locale: input.Locale,
			contextTerms: agent.ContextTerms(text), contextPath: path,
			commandTerms:      agent.CommandTerms(text),
			commandSearchDirs: slices.Clone(w.settings.CommandSearchDirs),
		},
	}, nil
}

func (h *Host) beginTurn(input TurnRequest, cancel context.CancelFunc) (*turn, error) {
	if err := h.lockMutation(input.Revision); err != nil {
		return nil, err
	}
	defer h.mu.Unlock()
	t, err := h.captureTurn(input, cancel)
	if err != nil {
		if err == errProject {
			h.release()
		}
		return nil, err
	}
	if err := h.turns.begin(t); err != nil {
		return nil, err
	}
	return t, nil
}

// A retry reuses only the selected exchange's inputs. Send resolves the
// coordinates again and validates the current revision and permissions.
func (h *Host) RetryTurn(ctx context.Context, rev, index int, locale string, emit func(TurnEvent) error) (State, error) {
	return h.RetryRequest(ctx, rev, index, locale, "", emit)
}

func (h *Host) RetryRequest(ctx context.Context, rev, index int, locale, id string, emit func(TurnEvent) error) (State, error) {
	if err := h.lockReadRevision(rev); err != nil {
		return State{}, err
	}
	messages := h.space.current.messages
	if index < 0 || index >= len(messages) {
		h.mu.RUnlock()
		return State{}, errInvalid
	}
	m := messages[index]
	accessChanged := m.referenceAccess != h.space.permissions
	h.mu.RUnlock()
	if m.HadReferences && (len(m.references) == 0 || accessChanged) {
		return State{}, errReattach
	}
	return h.Send(ctx, TurnRequest{RequestID: id, Revision: rev, Question: m.Question, Locale: locale, Patch: m.PatchRequested, References: m.references, ActivePath: m.contextPath}, emit)
}

func (h *Host) Send(ctx context.Context, input TurnRequest, emit func(TurnEvent) error) (State, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	if len(input.References) > 0 {
		extra, err := h.referencePrompt(ctx, input.Revision, input.References)
		if err != nil {
			return State{}, err
		}
		input.referenceText = extra
	}
	t, err := h.beginTurn(input, cancel)
	if err != nil {
		return State{}, err
	}
	defer h.turns.finish(t)
	if input.RequestID != "" {
		store, e := t.job.runtime.taskStore()
		if e != nil {
			return State{}, e
		}
		key := requestDigest(struct {
			ID, Project, Source, Prompt, Instructions, Browser, ActivePath string
			Write, Patch                                                   bool
		}{input.RequestID, t.job.folder.key(), t.job.source, t.prompt, t.job.instructions, t.job.rights.browser, t.job.contextPath, t.job.rights.write, t.patch})
		record, previous, e := store.reserve(t.owner, input.RequestID, "turn", key)
		if e != nil {
			return State{}, e
		}
		defer record.release()
		if previous != nil {
			return h.RecoverTurn(input.RequestID)
		}
		t.ticket = record
	}
	result, err := h.turns.run(ctx, t, t.publisher(emit))
	if err != nil {
		if err == errCLI {
			h.mu.Lock()
			h.space.revoke()
			h.mu.Unlock()
		}
		return State{}, err
	}
	state, err := h.commitTurn(ctx, t, result)
	if t.ticket != nil {
		status := "completed"
		switch {
		case err != nil || result.exchange.Error == errService.Error():
			status = "unknown"
		case result.exchange.Error == errStopped.Error():
			status = "stopped"
		case result.exchange.Error != "":
			status = "failed"
		}
		if e := t.ticket.finish(status); e != nil && err == nil {
			return state, errRequestUncertain
		}
	}
	return state, err
}

// Recover only the latest reply of this open chat. A receipt in another
// client can establish admission but is never authority to read its answer.
func (h *Host) RecoverTurn(id string) (State, error) {
	if !requestKey.MatchString(id) {
		return State{}, errInvalid
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	current := h.space.current
	if current == nil || len(current.messages) == 0 || current.messages[len(current.messages)-1].RequestID != id {
		return State{}, errRequestKnown
	}
	return h.snapshot(), nil
}

func (t *turn) publisher(emit func(TurnEvent) error) func(Event) error {
	return func(event Event) error {
		if emit == nil {
			return nil
		}
		return emit(TurnEvent{RunID: t.runID, Event: event})
	}
}

func (m *turnManager) run(ctx context.Context, t *turn, publish func(Event) error) (*turnResult, error) {
	// Give the caller a cancellation target before any dialog or launch.
	if err := publish(Event{Type: "started"}); err != nil {
		m.seal(t)
		return nil, errWorker
	}
	if err := m.prepare(ctx, t); err != nil {
		return nil, err
	}
	if t.ticket != nil {
		if err := t.ticket.admit(); err != nil {
			m.seal(t)
			m.disconnect()
			return nil, err
		}
	}
	return m.execute(ctx, t, publish), nil
}

type turnResult struct {
	exchange Exchange
	usage    Event
}

func (m *turnManager) execute(ctx context.Context, t *turn, emit func(Event) error) *turnResult {
	scope := t.job
	scope.onSteer = func(fn func(context.Context, string) (bool, error)) {
		m.setSteer(t, fn)
	}
	reply, err := m.engine.Run(ctx, sessionPrompt{Text: t.prompt, Scope: scope}, emit)
	m.seal(t)
	ctxErr := ctx.Err()
	tr := &turnResult{
		exchange: Exchange{RequestID: t.requestID, Question: t.text, Answer: reply.Answer, Steps: reply.Steps, PatchRequested: t.patch, contextPath: t.job.contextPath},
		usage:    reply.Usage,
	}
	if len(t.references) > 0 {
		tr.exchange.HadReferences = true
		tr.exchange.references = t.references
		tr.exchange.referenceAccess = t.job.rights
	}
	// Only a cooperative stop from a persistent provider leaves a reusable session.
	if (err != nil || ctxErr != nil) && (err != errStopped || !driverFor(t.job.source).reuseOnStop) {
		m.disconnect()
	}
	tr.complete(t.job, ctxErr, err)
	return tr
}

func (tr *turnResult) complete(j job, ctxErr, err error) {
	switch {
	case errors.Is(ctxErr, context.DeadlineExceeded):
		tr.exchange.Error = "TIMEOUT"
	case ctxErr != nil:
		tr.exchange.Error = errStopped.Error()
	case err != nil:
		switch err {
		case errWorker, errConfig, errLimit, errStopped, errACP, errCLI, errService:
			tr.exchange.Error = err.Error()
		default:
			tr.exchange.Error = errWorker.Error()
		}
	case j.rights.canPropose(j.source):
		tr.exchange.Proposals, _ = proposals(tr.exchange.Answer)
	}
}

func (h *Host) commitTurn(ctx context.Context, t *turn, tr *turnResult) (State, error) {
	// A second client may have removed or rotated a connection. Fetch the
	// latest picker entries outside the lock, then publish them with the turn.
	invalidated := tr.exchange.Error == errConfig.Error() && !externalSource(t.job.source)
	var profiles []Profile
	if invalidated {
		profiles, _ = t.job.runtime.config(ctx, ProviderInput{Type: "list"})
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.space.current == nil || h.space.version != t.revision {
		return State{}, errGone
	}
	if batch := t.job.writeBatch; batch != nil && len(batch.items) != 0 {
		h.lastWrite = batch
	}
	if invalidated {
		h.space.sources.profiles = profiles
		for _, chat := range h.space.chats {
			if chat.Source == t.job.source {
				chat.Source = sourceDetached
			}
		}
		h.space.revoke()
	} else {
		h.space.externalApproved = t.approved
	}
	h.space.current.record(tr)
	h.space.noteTurn()
	h.remember()
	return h.publish(), nil
}
