package chat

import (
	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/storage"
)

// WalkBranch traverses parent links from leafID to the root within one
// conversation and returns the selected path in chronological order.
// It rejects missing nodes, cycles, and cross-conversation parent references.
func WalkBranch(conversationID string, messages []storage.Message, leafID string) ([]storage.Message, error) {
	if leafID == "" {
		return nil, nil
	}
	byID := make(map[string]storage.Message, len(messages))
	for _, msg := range messages {
		if msg.ConversationID != conversationID {
			return nil, apperr.New(apperr.CodeStorageUnavailable, "chat.branch.cross_conversation")
		}
		byID[msg.ID] = msg
	}

	visited := make(map[string]struct{}, len(messages))
	reversed := make([]storage.Message, 0, 8)
	cur := leafID
	for cur != "" {
		if _, seen := visited[cur]; seen {
			return nil, apperr.New(apperr.CodeStorageUnavailable, "chat.branch.cycle")
		}
		msg, ok := byID[cur]
		if !ok {
			return nil, apperr.New(apperr.CodeStorageUnavailable, "chat.branch.dangling_parent")
		}
		visited[cur] = struct{}{}
		reversed = append(reversed, msg)
		if msg.ParentMessageID == nil {
			break
		}
		cur = *msg.ParentMessageID
	}

	path := make([]storage.Message, len(reversed))
	for i := range reversed {
		path[i] = reversed[len(reversed)-1-i]
	}
	return path, nil
}
