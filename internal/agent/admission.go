package agent

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
)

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
	if in.ScheduleTimezone != "" {
		parts = append(parts, "schedule-zone="+in.ScheduleTimezone)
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
	if in.ScheduleTimezone != "" && (in.Trigger != storage.TriggerInteractive || in.Work != nil || in.Intent != IntentSend || in.detachedBot != "" || in.scheduled != nil || !eligibleForProposal(in.Content)) {
		return in, apperr.New(apperr.CodeUnsupportedCapability, "schedule.invalid_input")
	}
	if in.TokenLimit < 0 || in.TokenLimit > 100000000 || (in.Work != nil && (in.Trigger != storage.TriggerInteractive || in.WebScope != "" || in.Intent != IntentSend || !in.Work.valid(in))) {
		return in, apperr.New(apperr.CodeUnsupportedCapability, "work.invalid")
	}
	return in, nil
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

	runID         string
	reused        bool
	runRecord     storage.Run
	inputRevision int64
	startEvent    storage.RunEvent
	botRecord     storage.Bot
	address       *addressPlan
	work          *workPlan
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

// Admission can read the current selection and specific targets, but has no
// need to materialize the history. Only the worker builds model context.
func (a *runAdmitter) loadConversationAndBot(ctx context.Context, tx storage.Tx) (storage.Conversation, error) {
	if a.job != nil {
		if err := a.job.prepare(ctx, tx, a.in.ConversationID); err != nil {
			return storage.Conversation{}, err
		}
	}
	// An isolated schedule execution must look absent even when it is busy.
	conv, err := tx.Conversations().Get(ctx, a.in.ConversationID)
	if errors.Is(err, sql.ErrNoRows) {
		return storage.Conversation{}, apperr.New(apperr.CodeStorageUnavailable, "chat.conversation_not_found")
	}
	if err != nil {
		return storage.Conversation{}, err
	}
	active, err := tx.Runs().FindActiveByConversation(ctx, conv.ID)
	if err != nil {
		return storage.Conversation{}, err
	}
	if active != nil {
		e := apperr.New(apperr.CodeRunBusy, "chat.run_busy")
		e.RunID = active.ID
		return storage.Conversation{}, e
	}
	if conv.SelectionRevision != a.in.ExpectedRevision {
		return storage.Conversation{}, apperr.New(apperr.CodeStaleSelection, "chat.stale_selection")
	}
	a.botRecord, err = tx.Bots().Get(ctx, conv.BotID)
	return conv, err
}

func (a *runAdmitter) message(ctx context.Context, tx storage.Tx, id string) (storage.Message, error) {
	msg, err := tx.Messages().Get(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || err == nil && msg.ConversationID != a.in.ConversationID {
		return storage.Message{}, apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
	}
	return msg, err
}

// Regenerating an answer reuses its original question. Never use a local
// display edit or accept a parent outside this conversation.
func (a *runAdmitter) regenerationSource(ctx context.Context, tx storage.Tx) (storage.Message, *string, error) {
	target, err := a.message(ctx, tx, strings.TrimSpace(a.in.TargetMessageID))
	if err != nil {
		return storage.Message{}, nil, err
	}
	var previous *string
	if target.Role == storage.RoleAssistant {
		if target.ParentMessageID == nil {
			return storage.Message{}, nil, apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
		}
		previous = target.ProducingRunID
		target, err = a.message(ctx, tx, *target.ParentMessageID)
		if err != nil {
			return storage.Message{}, nil, err
		}
	}
	if target.Role != storage.RoleUser {
		return storage.Message{}, nil, apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_regenerate_target")
	}
	return target, previous, nil
}

func (a *runAdmitter) appendInput(ctx context.Context, tx storage.Tx, conv storage.Conversation) (string, int64, error) {
	content := strings.TrimSpace(a.in.Content)
	parentID := conv.ActiveLeafMessageID
	switch a.in.Intent {
	case IntentSend:
		if content == "" {
			return "", 0, apperr.New(apperr.CodeStorageUnavailable, "chat.empty_message")
		}
	case IntentEditSend:
		targetID := strings.TrimSpace(a.in.TargetMessageID)
		if content == "" || targetID == "" {
			return "", 0, apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_edit_request")
		}
		target, err := a.message(ctx, tx, targetID)
		if err != nil {
			return "", 0, err
		}
		if target.Role != storage.RoleUser {
			return "", 0, apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
		}
		parentID = target.ParentMessageID
	default:
		return "", 0, apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_run_intent")
	}

	nextPos, err := tx.Messages().NextPosition(ctx, conv.ID)
	if err != nil {
		return "", 0, err
	}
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
	a.inputRevision = convRevision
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
	conv, err := a.loadConversationAndBot(ctx, tx)
	if err != nil {
		return err
	}
	// Delay appending a new user message until any policy preflight has
	// completed and been revalidated. Regeneration reuses the original input.
	var input storage.Message
	var previousRunID *string
	convRevision := conv.SelectionRevision
	inputText := a.in.Content
	if a.in.Intent == IntentRegenerate {
		input, previousRunID, err = a.regenerationSource(ctx, tx)
		if err != nil {
			return err
		}
		inputText = joinTextParts(input.Parts)
	}
	if a.in.scheduled == nil {
		if err := a.resolveTurnFeatures(ctx, tx, conv, inputText); err != nil {
			return err
		}
	}
	inputMsgID := input.ID
	if a.in.Intent != IntentRegenerate {
		inputMsgID, convRevision, err = a.appendInput(ctx, tx, conv)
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
