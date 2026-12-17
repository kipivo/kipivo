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
	runs    *agent.Manager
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

func (c *Chat) readyRuns() (*agent.Manager, storage.Store, error) {
	if c == nil || c.runs == nil || c.store == nil {
		if c != nil && c.initErr != nil {
			return nil, nil, c.initErr
		}
		return nil, nil, apperr.New(apperr.CodeStorageUnavailable, "storage.not_initialized")
	}
	return c.runs, c.store, nil
}

// createConversation returns the initial snapshot without a second read after commit.
func (c *Chat) createConversation(in chat.CreateInput) (chat.Snapshot, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.Snapshot{}, err
	}
	conv, err := svc.CreateConversation(context.Background(), in)
	if err != nil {
		return chat.Snapshot{}, err
	}
	return chat.Snapshot{Conversation: conv, SelectedPath: []storage.Message{}, Siblings: []chat.SiblingInfo{}, Composer: &chat.ComposerState{Attachments: []storage.Attachment{}}}, nil
}

// listConversations returns a page of local conversation summaries ordered by recent activity.
func (c *Chat) listConversations(ctx context.Context, in chat.ListInput) (chat.ListResult, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.ListResult{}, err
	}
	return svc.ListConversations(ctx, in)
}

// getConversation loads the selected branch snapshot and siblings for one conversation.
func (c *Chat) getConversation(ctx context.Context, conversationID string, withComposer bool) (chat.Snapshot, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.Snapshot{}, err
	}
	var snap chat.Snapshot
	if withComposer {
		snap, err = svc.OpenConversation(ctx, conversationID)
	} else {
		snap, err = svc.GetConversation(ctx, conversationID)
	}
	if err == nil && snap.ActiveRun == nil && c.runs != nil && snap.Conversation.ActiveLeafMessageID != nil {
		if d, ok := c.runs.PendingSchedule(conversationID, snap.Conversation.SelectionRevision); ok && d.LeafID == *snap.Conversation.ActiveLeafMessageID {
			snap.ScheduleProposalID = d.ID
		}
	}
	return snap, err
}

// selectBranch switches the selected branch with optimistic revision checks.
func (c *Chat) selectBranch(in chat.SelectBranchInput) (chat.Snapshot, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.Snapshot{}, err
	}
	return svc.SelectBranch(context.Background(), in)
}

// saveLocalAnswerEdit sets or clears a local display overlay on an assistant message.
func (c *Chat) saveLocalAnswerEdit(in chat.SaveLocalAnswerEditInput) (chat.Snapshot, error) {
	svc, err := c.ready()
	if err != nil {
		return chat.Snapshot{}, err
	}
	return svc.SaveLocalAnswerEdit(context.Background(), in)
}

// updateConversation patches sidebar metadata without changing the message selection.
func (c *Chat) updateConversation(in chat.UpdateConversationInput) (storage.Conversation, error) {
	svc, err := c.ready()
	if err != nil {
		return storage.Conversation{}, err
	}
	return svc.UpdateConversation(context.Background(), in)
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
	if len(res.DeletedIDs) > 0 {
		res.PendingFiles = c.sweepFiles(ctx)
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
	in.Composer = true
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

// Scheduled executions require the occurrence and run pair checked by the
// scheduler. A wake or receipt containing a run ID cannot grant chat control.
func (c *Chat) chatRun(ctx context.Context, runID string) (*agent.Manager, error) {
	runs, store, err := c.readyRuns()
	if err != nil {
		return nil, err
	}
	if err := store.Runs().CheckChatRun(ctx, runID); err != nil {
		return nil, err
	}
	return runs, nil
}

// cancelRun requests cancellation of an active run and returns its status.
func (c *Chat) cancelRun(ctx context.Context, runID string) (storage.RunStatus, error) {
	runs, err := c.chatRun(ctx, runID)
	if err != nil {
		return "", err
	}
	return runs.CancelRun(ctx, runID)
}

// ResolveToolApproval submits the user's explicit choice for a pending tool approval.
func (c *Chat) ResolveToolApproval(in ResolveToolApprovalInput) error {
	ctx := context.Background()
	in.RunID = strings.TrimSpace(in.RunID)
	runs, err := c.chatRun(ctx, in.RunID)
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
		ctx,
		in.RunID,
		in.CallID,
		permissions.ApprovalChoice(in.Choice),
		caps,
	)
}

// addTextAttachment stores a bounded managed copy of a text file scoped to the conversation's Bot.
func (c *Chat) addTextAttachment(in AddTextAttachmentInput) (storage.Attachment, error) {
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

type FileCleanupState struct {
	PendingFiles *int `json:"pendingFiles,omitempty"`
}

// deleteAttachment reports cleanup separately from the committed logical deletion.
func (c *Chat) deleteAttachment(conversationID string, attachmentID string) (FileCleanupState, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return FileCleanupState{}, err
	}
	ctx := context.Background()
	_, err = store.Attachments().Delete(ctx, strings.TrimSpace(conversationID), strings.TrimSpace(attachmentID))
	if errors.Is(err, sql.ErrNoRows) {
		return FileCleanupState{}, apperr.New(apperr.CodeStorageUnavailable, "attachment.not_found")
	}
	if err != nil {
		return FileCleanupState{}, err
	}
	return FileCleanupState{PendingFiles: c.sweepFiles(ctx)}, nil
}

func (c *Chat) sweepFiles(ctx context.Context) *int {
	if c.store != nil && c.dataDir != "" {
		_, _, _ = sqlite.SweepPendingCleanups(ctx, c.store, c.dataDir, os.Remove)
	}
	return c.pendingFiles(ctx)
}

// Missing counts mean that cleanup status is unavailable. Never report a failed
// deletion after the database already committed it.
func (c *Chat) pendingFiles(ctx context.Context) *int {
	if c.store == nil {
		return nil
	}
	count, err := c.store.Attachments().PendingCleanupCount(ctx)
	if err != nil {
		return nil
	}
	return &count
}

// retryPendingFileCleanups retries unlinking any pending or previously failed managed copies.
func (c *Chat) retryPendingFileCleanups() (int, error) {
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
	count := c.pendingFiles(context.Background())
	if count == nil {
		return 0, apperr.New(apperr.CodeStorageUnavailable, "attachment.cleanup_unavailable")
	}
	return *count, nil
}

func (c *Chat) saveDraft(id, content string) error {
	svc, err := c.ready()
	if err != nil {
		return err
	}
	return svc.SaveDraft(context.Background(), id, content)
}

func (c *Chat) previewContext(ctx context.Context, in ContextQuery) (agent.ContextPreview, error) {
	if c == nil || c.runs == nil || len(in.Draft) > 1<<20 {
		return agent.ContextPreview{}, apperr.New(apperr.CodeStorageUnavailable, "context.unavailable")
	}
	var preview agent.ContextPreview
	var err error
	if in.Editing {
		preview, err = c.runs.Preview(ctx, in.ConversationID, in.ProviderID, in.ModelID, in.Draft)
	} else {
		preview, err = c.runs.PreviewChat(ctx, in.ConversationID, in.ProviderID, in.ModelID, in.Draft, in.ScheduleTimezone)
	}
	if err == nil && strings.TrimSpace(in.Draft) != "" {
		c.runs.WarmWorker()
	}
	return preview, err
}

// acceptedRun checks a lost acknowledgment without starting work or contacting the provider.
func (c *Chat) acceptedRun(ctx context.Context, conversationID, clientRequestID string) (string, error) {
	_, store, err := c.readyRuns()
	if err != nil {
		return "", err
	}
	run, err := store.Runs().FindByClientRequest(ctx, strings.TrimSpace(clientRequestID))
	if err != nil {
		return "", err
	}
	if run == nil || run.ConversationID != strings.TrimSpace(conversationID) || run.Trigger != storage.TriggerInteractive {
		return "", nil
	}
	return run.ID, nil
}
