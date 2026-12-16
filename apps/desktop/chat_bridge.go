package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/tools"
)

const maxAttachmentBytes = 256 * 1024

// SearchMessagesInput queries local FTS5 message history.
type SearchMessagesInput struct {
	Query string `json:"query"`
	BotID string `json:"botId,omitempty"`
	Limit int    `json:"limit,omitempty"`
}

// AddTextAttachmentInput imports a bounded text attachment into a conversation's managed workspace.
type AddTextAttachmentInput struct {
	ConversationID string `json:"conversationId"`
	Name           string `json:"name"`
	MimeType       string `json:"mimeType,omitempty"`
	Content        string `json:"content"`
}

// ResolveToolApprovalInput carries the user's explicit inline approval choice for one pending call.
type ResolveToolApprovalInput struct {
	RunID        string   `json:"runId"`
	CallID       string   `json:"callId"`
	Choice       string   `json:"choice"`
	Capabilities []string `json:"capabilities,omitempty"`
}

// ChatRunEvent streams committed run events from Go to all attached pages.
var ChatRunEvent = mygo.NewEvent[storage.RunEvent]("chat:run-event")

// Chat exposes local conversation and run operations over the MyGo bridge.
type Chat struct {
	service chat.Service
	runs    agent.RunManager
	store   storage.Store
	dataDir string
	initErr error
	changed func()
}

func (c *Chat) ready() (chat.Service, error) {
	if c == nil || c.service == nil {
		if c != nil && c.initErr != nil {
			return nil, c.initErr
		}
		return nil, apperr.New(apperr.CodeStorageUnavailable, "storage.not_initialized")
	}
	return c.service, nil
}

func (c *Chat) readyRuns() (agent.RunManager, storage.Store, error) {
	if c == nil || c.runs == nil || c.store == nil {
		if c != nil && c.initErr != nil {
			return nil, nil, c.initErr
		}
		return nil, nil, apperr.New(apperr.CodeStorageUnavailable, "storage.not_initialized")
	}
	return c.runs, c.store, nil
}

// CreateConversation creates a new local conversation under the default or specified Bot.
func (c *Chat) CreateConversation(in chat.CreateInput) (storage.Conversation, error) {
	svc, err := c.ready()
	if err != nil {
		return storage.Conversation{}, err
	}
	return svc.CreateConversation(context.Background(), in)
}

// ListConversations returns a page of local conversation summaries ordered by recent activity.
func (c *Chat) ListConversations(in chat.ListInput) (chat.ListResult, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.ListResult{}, err
	}
	return svc.ListConversations(context.Background(), in)
}

// GetConversation loads the selected branch snapshot and siblings for one conversation.
func (c *Chat) GetConversation(conversationID string) (chat.Snapshot, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.Snapshot{}, err
	}
	return svc.GetConversation(context.Background(), conversationID)
}

// SelectBranch switches the selected branch with optimistic revision checks.
func (c *Chat) SelectBranch(in chat.SelectBranchInput) (chat.Snapshot, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.Snapshot{}, err
	}
	return svc.SelectBranch(context.Background(), in)
}

// SaveLocalAnswerEdit sets or clears a local display overlay on an assistant message.
func (c *Chat) SaveLocalAnswerEdit(in chat.SaveLocalAnswerEditInput) (chat.Snapshot, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.Snapshot{}, err
	}
	return svc.SaveLocalAnswerEdit(context.Background(), in)
}

// RenameConversation updates the title of one local conversation.
func (c *Chat) RenameConversation(in chat.RenameConversationInput) (storage.Conversation, error) {
	svc, err := c.ready()
	if err != nil {
		return storage.Conversation{}, err
	}
	return svc.RenameConversation(context.Background(), in)
}

// SetConversationPinned pins or unpins one local conversation.
func (c *Chat) SetConversationPinned(in chat.SetConversationPinnedInput) (storage.Conversation, error) {
	svc, err := c.ready()
	if err != nil {
		return storage.Conversation{}, err
	}
	return svc.SetConversationPinned(context.Background(), in)
}

// DeleteConversation removes a conversation and its branches when no run is active,
// then sweeps any unreferenced managed attachment copies recorded by the delete trigger.
func (c *Chat) DeleteConversation(conversationID string) error {
	svc, err := c.ready()
	if err != nil {
		return err
	}
	ctx := context.Background()
	if err := svc.DeleteConversation(ctx, conversationID); err != nil {
		return err
	}
	if c.changed != nil {
		c.changed()
	}
	if c.store != nil && c.dataDir != "" {
		_, _, _ = sqlite.SweepPendingCleanups(ctx, c.store, c.dataDir, os.Remove)
	}
	return nil
}

// BulkDeleteConversations removes multiple idle conversations, skipping any with active runs,
// then sweeps any unreferenced managed attachment copies.
func (c *Chat) BulkDeleteConversations(in chat.BulkDeleteConversationsInput) (chat.BulkDeleteConversationsResult, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.BulkDeleteConversationsResult{}, err
	}
	ctx := context.Background()
	res, err := svc.BulkDeleteConversations(ctx, in)
	if err != nil {
		return res, err
	}
	if len(res.DeletedIDs) > 0 && c.changed != nil {
		c.changed()
	}
	if len(res.DeletedIDs) > 0 && c.store != nil && c.dataDir != "" {
		_, _, _ = sqlite.SweepPendingCleanups(ctx, c.store, c.dataDir, os.Remove)
	}
	return res, nil
}

// StartRun accepts an interactive send, edit-and-send, or regenerate request.
func (c *Chat) StartRun(in agent.StartRunInput) (string, error) {
	runs, _, err := c.readyRuns()
	if err != nil {
		return "", err
	}
	// Trigger is always owned by the Go boundary, never trusted from UI input.
	in.Trigger = storage.TriggerInteractive
	return runs.StartRun(context.Background(), in)
}

// ReadRunPage returns one committed prefix or a request for snapshot recovery.
func (c *Chat) ReadRunPage(runID string, after int64) (storage.RunEventPage, error) {
	_, store, err := c.readyRuns()
	var page storage.RunEventPage
	if err != nil {
		return page, err
	}
	err = store.WithinTx(context.Background(), func(ctx context.Context, tx storage.Tx) error {
		var e error
		page, e = tx.Runs().EventPage(ctx, runID, after)
		return e
	})
	return page, err
}

// ListRunEvents keeps the original binding for clients that drain by sequence.
func (c *Chat) ListRunEvents(runID string, afterSeq int64) ([]storage.RunEvent, error) {
	page, err := c.ReadRunPage(runID, afterSeq)
	if err != nil {
		return nil, err
	}
	if page.Reset {
		return nil, apperr.New(apperr.CodeStaleSelection, "run.snapshot_required")
	}
	return page.Events, nil
}

// CancelRun requests cancellation of an active run and returns its status.
func (c *Chat) CancelRun(runID string) (storage.RunStatus, error) {
	runs, _, err := c.readyRuns()
	if err != nil {
		return "", err
	}
	return runs.CancelRun(context.Background(), runID)
}

// ResolveToolApproval submits the user's explicit choice for a pending tool approval.
func (c *Chat) ResolveToolApproval(in ResolveToolApprovalInput) error {
	runs, _, err := c.readyRuns()
	if err != nil {
		return err
	}
	caps := make([]tools.Capability, 0, len(in.Capabilities))
	for _, raw := range in.Capabilities {
		switch tools.Capability(raw) {
		case tools.CapWebSearch, tools.CapFetchContent:
			caps = append(caps, tools.Capability(raw))
		}
	}
	return runs.ResolveApproval(
		context.Background(),
		in.RunID,
		in.CallID,
		permissions.ApprovalChoice(in.Choice),
		caps,
	)
}

// SearchMessages performs local offline full-text search across stored messages.
func (c *Chat) SearchMessages(in SearchMessagesInput) ([]storage.SearchHit, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return nil, err
	}
	return store.Messages().Search(context.Background(), in.Query, in.BotID, in.Limit)
}

// ListAttachments returns managed attachments belonging to conversationID.
func (c *Chat) ListAttachments(conversationID string) ([]storage.Attachment, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return nil, err
	}
	return store.Attachments().ListByConversation(context.Background(), strings.TrimSpace(conversationID))
}

// AddTextAttachment stores a bounded managed copy of a text file scoped to the conversation's Bot.
func (c *Chat) AddTextAttachment(in AddTextAttachmentInput) (storage.Attachment, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return storage.Attachment{}, err
	}
	convID := strings.TrimSpace(in.ConversationID)
	name := filepath.Base(strings.TrimSpace(in.Name))
	if convID == "" || name == "" || name == "." || name == "/" || strings.Contains(name, "..") {
		return storage.Attachment{}, apperr.New(apperr.CodeUnsupportedCapability, "attachment.invalid_name")
	}
	raw := []byte(in.Content)
	if len(raw) == 0 || len(raw) > maxAttachmentBytes {
		return storage.Attachment{}, apperr.New(apperr.CodeUnsupportedCapability, "attachment.invalid_size")
	}
	ctx := context.Background()
	conv, err := store.Conversations().Get(ctx, convID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return storage.Attachment{}, apperr.New(apperr.CodeStorageUnavailable, "chat.conversation_not_found")
		}
		return storage.Attachment{}, err
	}

	attID := "att_" + uuid.NewString()
	sum := sha256.Sum256(raw)
	storagePath := ""
	if c.dataDir != "" {
		dir := filepath.Join(c.dataDir, "attachments", conv.BotID)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return storage.Attachment{}, apperr.New(apperr.CodeStorageUnavailable, "attachment.dir_failed")
		}
		storagePath = filepath.Join(dir, attID+".txt")
		if err := os.WriteFile(storagePath, raw, 0o600); err != nil {
			return storage.Attachment{}, apperr.New(apperr.CodeStorageUnavailable, "attachment.write_failed")
		}
	}

	mimeType := strings.TrimSpace(in.MimeType)
	if mimeType == "" {
		mimeType = "text/plain"
	}
	excerpt, _, _ := storage.TruncateUTF8(strings.TrimSpace(in.Content), 1024)
	att := storage.Attachment{
		ID:             attID,
		BotID:          conv.BotID,
		ConversationID: conv.ID,
		Name:           name,
		MimeType:       mimeType,
		SizeBytes:      int64(len(raw)),
		SHA256:         hex.EncodeToString(sum[:]),
		StoragePath:    storagePath,
		Excerpt:        excerpt,
		CreatedAt:      time.Now().UTC(),
	}
	if err := store.Attachments().Create(ctx, att); err != nil {
		if storagePath != "" {
			_ = os.Remove(storagePath)
		}
		return storage.Attachment{}, err
	}
	return att, nil
}

// DeleteAttachment removes a managed attachment record and sweeps its unreferenced copy on disk.
func (c *Chat) DeleteAttachment(conversationID string, attachmentID string) error {
	_, store, err := c.readyRuns()
	if err != nil {
		return err
	}
	ctx := context.Background()
	_, err = store.Attachments().Delete(ctx, strings.TrimSpace(conversationID), strings.TrimSpace(attachmentID))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return apperr.New(apperr.CodeStorageUnavailable, "attachment.not_found")
		}
		return err
	}
	if c.dataDir != "" {
		_, _, _ = sqlite.SweepPendingCleanups(ctx, store, c.dataDir, os.Remove)
	}
	return nil
}

// PendingFileCount exposes only profile-level cleanup state.
func (c *Chat) PendingFileCount() (int, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return 0, err
	}
	items, err := store.Attachments().ListPendingCleanups(context.Background())
	if err != nil {
		return 0, apperr.New(apperr.CodeStorageUnavailable, "attachment.cleanup_unavailable")
	}
	return len(items), nil
}

// RetryPendingFileCleanups retries unlinking any pending or previously failed managed copies.
func (c *Chat) RetryPendingFileCleanups() (int, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return 0, err
	}
	if c.dataDir == "" {
		return 0, apperr.New(apperr.CodeStorageUnavailable, "attachment.cleanup_unavailable")
	}
	if _, _, err := sqlite.SweepPendingCleanups(context.Background(), store, c.dataDir, os.Remove); err != nil {
		return 0, apperr.New(apperr.CodeStorageUnavailable, "attachment.cleanup_unavailable")
	}
	return c.PendingFileCount()
}

func (c *Chat) LoadDraft(id string) (string, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return "", err
	}
	return store.Conversations().Draft(context.Background(), strings.TrimSpace(id))
}
func (c *Chat) SaveDraft(id, content string) error {
	_, store, err := c.readyRuns()
	if err != nil {
		return err
	}
	if len(content) > 1<<20 {
		return apperr.New(apperr.CodeStorageUnavailable, "draft.too_large")
	}
	return store.Conversations().SaveDraft(context.Background(), strings.TrimSpace(id), content)
}

func (c *Chat) PreviewContext(id, providerID, modelID, draft string) (agent.ContextPreview, error) {
	m, ok := c.runs.(*agent.Manager)
	if !ok || len(draft) > 1<<20 {
		return agent.ContextPreview{}, apperr.New(apperr.CodeStorageUnavailable, "context.unavailable")
	}
	preview, err := m.Preview(context.Background(), id, providerID, modelID, draft)
	if err == nil && strings.TrimSpace(draft) != "" {
		m.WarmWorker()
	}
	return preview, err
}

// AcceptedRun checks a lost acknowledgment without starting work or contacting the provider.
func (c *Chat) AcceptedRun(conversationID, clientRequestID string) (string, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return "", err
	}
	run, err := store.Runs().FindByClientRequest(context.Background(), strings.TrimSpace(clientRequestID))
	if err != nil {
		return "", err
	}
	if run == nil || run.ConversationID != strings.TrimSpace(conversationID) || run.Trigger != storage.TriggerInteractive {
		return "", nil
	}
	return run.ID, nil
}
