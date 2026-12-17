package chat

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

type service struct {
	store storage.Store
}

// NewService constructs a conversation Service backed by store.
func NewService(store storage.Store) Service {
	return &service{store: store}
}

func (s *service) CreateConversation(ctx context.Context, in CreateInput) (storage.Conversation, error) {
	botID := strings.TrimSpace(in.BotID)
	if botID == "" {
		bot, err := s.store.Bots().EnsureDefault(ctx)
		if err != nil {
			return storage.Conversation{}, err
		}
		botID = bot.ID
	} else {
		if _, err := s.store.Bots().Get(ctx, botID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return storage.Conversation{}, apperr.New(apperr.CodeStorageUnavailable, "chat.bot_not_found")
			}
			return storage.Conversation{}, err
		}
	}

	now := time.Now().UTC()
	conv := storage.Conversation{
		ID:                "conv_" + uuid.NewString(),
		BotID:             botID,
		Title:             strings.TrimSpace(in.Title),
		SelectionRevision: 1,
		NextPosition:      1,
		LastActivityAt:    now,
		CreatedAt:         now,
	}
	if err := s.store.Conversations().Create(ctx, conv); err != nil {
		return storage.Conversation{}, err
	}
	return conv, nil
}

func (s *service) ListConversations(ctx context.Context, in ListInput) (ListResult, error) {
	var page ListResult
	err := s.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		var err error
		page, err = listConversations(ctx, tx, in)
		return err
	})
	if err != nil {
		return ListResult{}, err
	}
	return page, nil
}

func listConversations(ctx context.Context, tx storage.Tx, in ListInput) (ListResult, error) {
	limit := in.Limit
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	items, nextCursor, err := tx.Conversations().List(ctx, in.Cursor, limit)
	if err != nil {
		return ListResult{}, err
	}
	active, err := tx.Runs().ListActive(ctx)
	if err != nil {
		return ListResult{}, err
	}
	status := make(map[string]storage.RunStatus, len(active))
	for _, run := range active {
		status[run.ConversationID] = run.Status
	}
	summaries := make([]Summary, len(items))
	for i, c := range items {
		summaries[i] = Summary{
			ActiveStatus:   status[c.ID],
			ID:             c.ID,
			BotID:          c.BotID,
			Title:          c.Title,
			PinnedAt:       c.PinnedAt,
			LastActivityAt: c.LastActivityAt,
		}
	}
	page := ListResult{Items: summaries, NextCursor: nextCursor}
	// Cleanup is advisory. An unavailable count must not hide the sidebar.
	if in.Cursor == "" {
		if count, err := tx.Attachments().PendingCleanupCount(ctx); err == nil {
			page.PendingFiles = &count
		}
	}
	return page, nil
}

// The same repositories also hold private scheduled executions. Resolve the
// user's conversation before reading or changing any of its messages or drafts.
func (s *service) withConversation(ctx context.Context, id string, fn func(context.Context, storage.Tx, storage.Conversation) error) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return apperr.New(apperr.CodeStorageUnavailable, "chat.conversation_not_found")
	}
	return s.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		conv, err := visibleConversation(ctx, tx, id)
		if err != nil {
			return err
		}
		return fn(ctx, tx, conv)
	})
}

// Commands and reads return only the snapshot of the transaction they commit.
// A projection failure rolls the command back, including selection hints.
func (s *service) withSnapshot(ctx context.Context, id string, fn func(context.Context, storage.Tx, storage.Conversation) (Snapshot, error)) (Snapshot, error) {
	var snapshot Snapshot
	err := s.withConversation(ctx, id, func(ctx context.Context, tx storage.Tx, conv storage.Conversation) error {
		var err error
		snapshot, err = fn(ctx, tx, conv)
		return err
	})
	if err != nil {
		return Snapshot{}, err
	}
	return snapshot, nil
}

func (s *service) GetConversation(ctx context.Context, conversationID string) (Snapshot, error) {
	return s.withSnapshot(ctx, conversationID, readSnapshot)
}

func (s *service) OpenConversation(ctx context.Context, conversationID string) (Snapshot, error) {
	return s.withSnapshot(ctx, conversationID, func(ctx context.Context, tx storage.Tx, conv storage.Conversation) (Snapshot, error) {
		snapshot, err := readSnapshot(ctx, tx, conv)
		if err != nil {
			return Snapshot{}, err
		}
		draft, err := tx.Conversations().Draft(ctx, conv.ID)
		if err != nil {
			return Snapshot{}, err
		}
		files, err := tx.Attachments().ListByConversation(ctx, conv.ID)
		if err != nil {
			return Snapshot{}, err
		}
		snapshot.Composer = &ComposerState{Draft: draft, Attachments: files}
		return snapshot, nil
	})
}

func visibleConversation(ctx context.Context, tx storage.Tx, id string) (storage.Conversation, error) {
	conv, err := tx.Conversations().Get(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return storage.Conversation{}, apperr.New(apperr.CodeStorageUnavailable, "chat.conversation_not_found")
	}
	return conv, err
}

func readMessageTree(ctx context.Context, tx storage.Tx, id string) (messageTree, error) {
	messages, err := tx.Messages().ListByConversation(ctx, id)
	if err != nil {
		return messageTree{}, err
	}
	return newMessageTree(id, messages)
}

func readSnapshot(ctx context.Context, tx storage.Tx, conv storage.Conversation) (Snapshot, error) {
	tree, err := readMessageTree(ctx, tx, conv.ID)
	if err != nil {
		return Snapshot{}, err
	}
	var leafID string
	if conv.ActiveLeafMessageID != nil {
		leafID = *conv.ActiveLeafMessageID
	}
	path, err := walkBranch(tree.byID, leafID)
	if err != nil {
		return Snapshot{}, err
	}
	return projectSnapshot(ctx, tx, conv, tree, path)
}

func projectSnapshot(ctx context.Context, tx storage.Tx, conv storage.Conversation, tree messageTree, selectedPath []storage.Message) (Snapshot, error) {
	id := conv.ID
	if selectedPath == nil {
		selectedPath = []storage.Message{}
	}
	siblings := tree.siblings(selectedPath)

	activeRun, err := tx.Runs().FindActiveByConversation(ctx, id)
	if err != nil {
		return Snapshot{}, err
	}

	pathIDs := make([]string, len(selectedPath))
	for i, m := range selectedPath {
		pathIDs[i] = m.ID
	}
	unattached, err := tx.Runs().ListUnattachedTerminalByInput(ctx, pathIDs)
	if err != nil {
		return Snapshot{}, err
	}

	var cursorSeq int64
	if activeRun != nil {
		cursorSeq = activeRun.LastSeq
	}

	// Collect persisted tool events for the selected path's producing runs (and active run)
	// so reopening a completed turn or switching branches restores call IDs and sources offline.
	seenRuns := make(map[string]struct{})
	var runOrder []string
	var failedRuns []string
	for _, m := range selectedPath {
		if m.ProducingRunID != nil && *m.ProducingRunID != "" {
			if _, ok := seenRuns[*m.ProducingRunID]; !ok {
				seenRuns[*m.ProducingRunID] = struct{}{}
				runOrder = append(runOrder, *m.ProducingRunID)
				if m.CompletionState == storage.CompletionFailed {
					failedRuns = append(failedRuns, *m.ProducingRunID)
				}
			}
		}
	}
	if activeRun != nil {
		if _, ok := seenRuns[activeRun.ID]; !ok {
			seenRuns[activeRun.ID] = struct{}{}
			runOrder = append(runOrder, activeRun.ID)
		}
	}
	// A cancelled or failed parent can have children even before its first
	// assistant delta. Keep their tool cards reachable on the input message.
	for _, r := range unattached {
		runOrder = append(runOrder, r.ID)
		if r.Status == storage.RunStatusFailed {
			failedRuns = append(failedRuns, r.ID)
		}
	}
	outputLimits, err := tx.Conversations().ChatOutputLimits(ctx, id, failedRuns)
	if err != nil {
		return Snapshot{}, err
	}
	var toolEvents []storage.RunEvent
	for _, rid := range runOrder {
		evs, evErr := tx.Runs().SnapshotEvents(ctx, rid)
		if evErr != nil {
			return Snapshot{}, evErr
		}
		toolEvents = append(toolEvents, evs...)
	}

	origins, err := tx.Bots().DelegationOrigins(ctx, id)
	if err != nil {
		return Snapshot{}, err
	}
	var parent string
	for i := range selectedPath {
		selectedPath[i].DelegatedFrom = origins[selectedPath[i].ID]
		if i == 0 {
			parent = selectedPath[i].DelegatedFrom
		}
	}
	return Snapshot{
		DelegatedFrom:          parent,
		Conversation:           conv,
		SelectedPath:           selectedPath,
		Siblings:               siblings,
		ActiveRun:              activeRun,
		UnattachedTerminalRuns: unattached,
		OutputLimits:           outputLimits,
		ToolEvents:             toolEvents,
		CursorSeq:              cursorSeq,
	}, nil
}

func (s *service) SelectBranch(ctx context.Context, in SelectBranchInput) (Snapshot, error) {
	convID := strings.TrimSpace(in.ConversationID)
	targetID := strings.TrimSpace(in.TargetMessageID)
	if convID == "" || targetID == "" {
		return Snapshot{}, apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_branch_target")
	}

	mode := in.Mode
	if mode == "" {
		mode = BranchSelectRestoreSubtree
	}
	if mode != BranchSelectRestoreSubtree && mode != BranchSelectExactEndpoint {
		return Snapshot{}, apperr.New(apperr.CodeStorageUnavailable, "chat.invalid_branch_mode")
	}

	return s.withSnapshot(ctx, convID, func(ctx context.Context, tx storage.Tx, conv storage.Conversation) (Snapshot, error) {
		tree, err := readMessageTree(ctx, tx, conv.ID)
		if err != nil {
			return Snapshot{}, err
		}
		path, err := tree.selectBranch(targetID, mode)
		if err != nil {
			return Snapshot{}, err
		}
		leafID := path[len(path)-1].ID
		if _, err := tx.Conversations().UpdateSelection(ctx, conv.ID, &leafID, in.ExpectedRevision); err != nil {
			return Snapshot{}, err
		}
		// Only changed hints need writes. Keep the returned path in sync without
		// reloading the full tree and all message parts after selecting a leaf.
		for i := 1; i < len(path); i++ {
			parent, childID := &path[i-1], path[i].ID
			if parent.LastSelectedChildID != nil && *parent.LastSelectedChildID == childID {
				continue
			}
			if err := tx.Messages().UpdateLastSelectedChild(ctx, parent.ID, childID); err != nil {
				return Snapshot{}, err
			}
			parent.LastSelectedChildID = &childID
		}
		updated, err := visibleConversation(ctx, tx, conv.ID)
		if err != nil {
			return Snapshot{}, err
		}
		return projectSnapshot(ctx, tx, updated, tree, path)
	})
}

func (s *service) SaveLocalAnswerEdit(ctx context.Context, in SaveLocalAnswerEditInput) (Snapshot, error) {
	convID := strings.TrimSpace(in.ConversationID)
	msgID := strings.TrimSpace(in.MessageID)
	if convID == "" || msgID == "" {
		return Snapshot{}, apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
	}

	return s.withSnapshot(ctx, convID, func(ctx context.Context, tx storage.Tx, conv storage.Conversation) (Snapshot, error) {
		err := tx.Messages().SetLocalEdit(ctx, conv.ID, msgID, in.Content)
		if errors.Is(err, sql.ErrNoRows) {
			return Snapshot{}, apperr.New(apperr.CodeStorageUnavailable, "chat.assistant_message_not_found")
		}
		if err != nil {
			return Snapshot{}, err
		}
		return readSnapshot(ctx, tx, conv)
	})
}

func (s *service) SaveDraft(ctx context.Context, conversationID, content string) error {
	if len(content) > 1<<20 {
		return apperr.New(apperr.CodeStorageUnavailable, "draft.too_large")
	}
	return s.withConversation(ctx, conversationID, func(ctx context.Context, tx storage.Tx, conv storage.Conversation) error {
		return tx.Conversations().SaveDraft(ctx, conv.ID, content)
	})
}

func (s *service) UpdateConversation(ctx context.Context, in UpdateConversationInput) (storage.Conversation, error) {
	id := strings.TrimSpace(in.ConversationID)
	if id == "" {
		return storage.Conversation{}, apperr.New(apperr.CodeStorageUnavailable, "chat.conversation_not_found")
	}
	if in.Title == nil && in.Pinned == nil {
		return storage.Conversation{}, apperr.New(apperr.CodeRequestConflict, "chat.empty_update")
	}
	if in.Title != nil {
		title := strings.TrimSpace(*in.Title)
		if title == "" {
			return storage.Conversation{}, apperr.New(apperr.CodeRequestConflict, "chat.title_required")
		}
		title, _, _ = storage.TruncateUTF8(title, 240)
		in.Title = &title
	}
	conv, err := s.store.Conversations().UpdateMetadata(ctx, id, in.Title, in.Pinned)
	if errors.Is(err, sql.ErrNoRows) {
		return storage.Conversation{}, apperr.New(apperr.CodeStorageUnavailable, "chat.conversation_not_found")
	}
	return conv, err
}

func (s *service) DeleteConversation(ctx context.Context, conversationID string) error {
	id := strings.TrimSpace(conversationID)
	if id == "" {
		return apperr.New(apperr.CodeStorageUnavailable, "chat.conversation_not_found")
	}
	return s.store.Conversations().Delete(ctx, id)
}

func (s *service) BulkDeleteConversations(ctx context.Context, in BulkDeleteConversationsInput) (BulkDeleteConversationsResult, error) {
	var result BulkDeleteConversationsResult
	err := s.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
		var err error
		result, err = deleteIdleConversations(ctx, tx.Conversations(), in)
		return err
	})
	if err != nil {
		return BulkDeleteConversationsResult{}, err
	}
	return result, nil
}

func deleteIdleConversations(ctx context.Context, conversations storage.ConversationRepository, in BulkDeleteConversationsInput) (BulkDeleteConversationsResult, error) {
	res := BulkDeleteConversationsResult{
		DeletedIDs:       make([]string, 0, len(in.ConversationIDs)),
		SkippedActiveIDs: make([]string, 0),
	}
	seen := make(map[string]struct{}, len(in.ConversationIDs))
	for _, raw := range in.ConversationIDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		err := conversations.Delete(ctx, id)
		if err != nil {
			var appErr *apperr.Error
			if errors.As(err, &appErr) && appErr.Code == apperr.CodeRunBusy {
				res.SkippedActiveIDs = append(res.SkippedActiveIDs, id)
				continue
			}
			return res, err
		}
		res.DeletedIDs = append(res.DeletedIDs, id)
	}
	return res, nil
}
