package agent

import (
	"context"
	"strings"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

const detachedFingerprint = "detached/v1/"

type DetachedReceipt struct {
	RequestID      string `json:"requestId"`
	ConversationID string `json:"conversationId"`
	RunID          string `json:"runId"`
}

type DetachedRequest struct {
	RequestID, BotID, ProviderID, ModelID, Prompt string
	TokenLimit                                    int
}

func detachedKey(id string) (string, error) {
	u, err := uuid.Parse(id)
	if err != nil || u == uuid.Nil || u.String() != id {
		return "", apperr.New(apperr.CodeRequestConflict, "daemon.invalid_request_id")
	}
	return "cli_" + id, nil
}

// DetachedReceipt only resolves an accepted run in this mounted store.
// A deleted run and a request that never arrived both have unknown outcomes.
func (m *Manager) DetachedReceipt(ctx context.Context, id string) (DetachedReceipt, error) {
	return m.detachedReceipt(ctx, id, "")
}

func (m *Manager) detachedReceipt(ctx context.Context, id, fingerprint string) (DetachedReceipt, error) {
	key, err := detachedKey(id)
	if err != nil {
		return DetachedReceipt{}, err
	}
	run, err := m.store.Runs().FindByClientRequest(ctx, key)
	if err != nil {
		return DetachedReceipt{}, err
	}
	if run == nil || run.Trigger != storage.TriggerScheduled || !strings.HasPrefix(run.RequestFingerprint, detachedFingerprint) {
		return DetachedReceipt{}, apperr.New(apperr.CodeRunInterrupted, "daemon.unknown_receipt")
	}
	if fingerprint != "" && fingerprint != run.RequestFingerprint {
		return DetachedReceipt{}, apperr.New(apperr.CodeRequestConflict, "chat.request_conflict")
	}
	return DetachedReceipt{RequestID: id, ConversationID: run.ConversationID, RunID: run.ID}, nil
}

func (m *Manager) StartDetached(ctx context.Context, req DetachedRequest, retry bool) (DetachedReceipt, error) {
	key, err := detachedKey(req.RequestID)
	if err != nil {
		return DetachedReceipt{}, err
	}
	if strings.TrimSpace(req.BotID) == "" || len(req.Prompt) > 65536 || strings.TrimSpace(req.Prompt) == "" {
		return DetachedReceipt{}, apperr.New(apperr.CodeRequestConflict, "daemon.invalid_run")
	}
	in, err := normalizeStartRunInput(StartRunInput{
		detachedBot: req.BotID, ClientRequestID: key, ConversationID: "conv_" + uuid.NewString(), ExpectedRevision: 1,
		Intent: IntentSend, Trigger: storage.TriggerScheduled, ProviderID: req.ProviderID, ModelID: req.ModelID, Content: req.Prompt, TokenLimit: req.TokenLimit,
	})
	if err != nil {
		return DetachedReceipt{}, err
	}
	fp, err := requestFingerprint(in)
	if err != nil {
		return DetachedReceipt{}, err
	}
	// An explicit retry must never admit a replacement after deletion.
	if !retry {
		if _, err := m.StartRun(ctx, in); err != nil {
			return DetachedReceipt{}, err
		}
	}
	return m.detachedReceipt(ctx, req.RequestID, fp)
}
