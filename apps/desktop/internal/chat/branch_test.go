package chat

import (
	"errors"
	"testing"

	"kipivo.local/desktop/internal/apperr"
	"kipivo.local/desktop/internal/storage"
)

func strPtr(s string) *string { return &s }

func TestWalkBranchChronological(t *testing.T) {
	msgs := []storage.Message{
		{ID: "q1", ConversationID: "c1", Role: storage.RoleUser},
		{ID: "a1", ConversationID: "c1", ParentMessageID: strPtr("q1"), Role: storage.RoleAssistant},
		{ID: "a2", ConversationID: "c1", ParentMessageID: strPtr("q1"), Role: storage.RoleAssistant},
		{ID: "q2", ConversationID: "c1", ParentMessageID: strPtr("a2"), Role: storage.RoleUser},
	}

	got, err := WalkBranch("c1", msgs, "q2")
	if err != nil {
		t.Fatalf("WalkBranch returned error: %v", err)
	}
	if len(got) != 3 || got[0].ID != "q1" || got[1].ID != "a2" || got[2].ID != "q2" {
		t.Fatalf("unexpected branch path: %+v", got)
	}
}

func TestWalkBranchRejectsBrokenAncestry(t *testing.T) {
	t.Run("cycle", func(t *testing.T) {
		msgs := []storage.Message{
			{ID: "m1", ConversationID: "c1", ParentMessageID: strPtr("m2")},
			{ID: "m2", ConversationID: "c1", ParentMessageID: strPtr("m1")},
		}
		_, err := WalkBranch("c1", msgs, "m1")
		var appErr *apperr.Error
		if !errors.As(err, &appErr) || appErr.Code != apperr.CodeStorageUnavailable {
			t.Fatalf("expected STORAGE_UNAVAILABLE for cycle, got %v", err)
		}
	})

	t.Run("cross-conversation", func(t *testing.T) {
		msgs := []storage.Message{
			{ID: "m1", ConversationID: "c2"},
		}
		_, err := WalkBranch("c1", msgs, "m1")
		var appErr *apperr.Error
		if !errors.As(err, &appErr) || appErr.Code != apperr.CodeStorageUnavailable {
			t.Fatalf("expected STORAGE_UNAVAILABLE for cross-conversation message, got %v", err)
		}
	})
}
