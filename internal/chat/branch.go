package chat

import (
	"cmp"
	"slices"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

// WalkBranch traverses parent links from leafID to the root within one
// conversation and returns the selected path in chronological order.
// It rejects missing nodes, cycles, and cross-conversation parent references.
func WalkBranch(conversationID string, messages []storage.Message, leafID string) ([]storage.Message, error) {
	if leafID == "" {
		return nil, nil
	}
	byID, err := indexMessages(conversationID, messages)
	if err != nil {
		return nil, err
	}
	return walkBranch(byID, leafID)
}

func indexMessages(conversationID string, messages []storage.Message) (map[string]*storage.Message, error) {
	byID := make(map[string]*storage.Message, len(messages))
	for i := range messages {
		msg := &messages[i]
		if msg.ConversationID != conversationID {
			return nil, apperr.New(apperr.CodeStorageUnavailable, "chat.branch.cross_conversation")
		}
		byID[msg.ID] = msg
	}
	return byID, nil
}

func walkBranch(byID map[string]*storage.Message, leafID string) ([]storage.Message, error) {
	if leafID == "" {
		return nil, nil
	}
	visited := make(map[string]struct{}, len(byID))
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
		reversed = append(reversed, *msg)
		if msg.ParentMessageID == nil {
			break
		}
		cur = *msg.ParentMessageID
	}

	slices.Reverse(reversed)
	return reversed, nil
}

// Snapshots and branch selection share the same ordering of siblings.
// Context-only callers of WalkBranch do not need this child index.
type messageTree struct {
	byID     map[string]*storage.Message
	children map[string][]string
}

func parentID(m storage.Message) string {
	if m.ParentMessageID == nil {
		return ""
	}
	return *m.ParentMessageID
}

func newMessageTree(conversationID string, messages []storage.Message) (messageTree, error) {
	byID, err := indexMessages(conversationID, messages)
	if err != nil {
		return messageTree{}, err
	}
	children := make(map[string][]string, len(messages))
	for _, m := range messages {
		key := parentID(m)
		children[key] = append(children[key], m.ID)
	}
	for _, group := range children {
		slices.SortFunc(group, func(a, b string) int {
			return cmp.Or(cmp.Compare(byID[a].Position, byID[b].Position), cmp.Compare(a, b))
		})
	}
	return messageTree{byID: byID, children: children}, nil
}

func (tree messageTree) selectBranch(target string, mode BranchSelectionMode) ([]storage.Message, error) {
	if _, ok := tree.byID[target]; !ok {
		return nil, apperr.New(apperr.CodeStorageUnavailable, "chat.message_not_found")
	}
	leaf := target
	if mode == BranchSelectRestoreSubtree {
		visited := make(map[string]bool)
		for len(tree.children[leaf]) > 0 {
			if visited[leaf] {
				return nil, apperr.New(apperr.CodeStorageUnavailable, "chat.branch.cycle")
			}
			visited[leaf] = true
			group := tree.children[leaf]
			// The hint is advisory and may be stale. Follow only direct children.
			if hint := tree.byID[leaf].LastSelectedChildID; hint != nil && slices.Contains(group, *hint) {
				leaf = *hint
			} else {
				leaf = group[len(group)-1]
			}
		}
	}
	return walkBranch(tree.byID, leaf)
}

func (tree messageTree) siblings(path []storage.Message) []SiblingInfo {
	out := []SiblingInfo{}
	for _, m := range path {
		group := tree.children[parentID(m)]
		if len(group) > 1 {
			out = append(out, SiblingInfo{MessageID: m.ID, SiblingIDs: group, Index: slices.Index(group, m.ID)})
		}
	}
	return out
}
