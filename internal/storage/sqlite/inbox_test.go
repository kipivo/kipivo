package sqlite

import "testing"

func TestInboxPageGlobalUnreadAndBoundaries(t *testing.T) {
	db := scheduleFixture(t, map[string]int{"a": 26})
	ctx := t.Context()
	for _, tc := range []struct {
		name, filter string
		offset, n    int
		more         bool
	}{
		{"first", "", 0, 25, true}, {"last", "", 25, 1, false}, {"exact", "unread", 0, 25, false}, {"empty", "failed", 0, 0, false}, {"past end", "", 26, 0, false}, {"active", "running", 0, 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			page, err := db.InboxPage(ctx, "", tc.filter, tc.offset)
			if err != nil || page.Unread != 25 || len(page.Items) != tc.n || page.HasMore != tc.more {
				t.Fatalf("rows=%d more=%t unread=%d err=%v", len(page.Items), page.HasMore, page.Unread, err)
			}
		})
	}
	first, err := db.InboxPage(ctx, "a-000", "", 0)
	if err != nil || len(first.Items) == 0 || first.Items[0].ID != "a-000" {
		t.Fatal("notification not pinned", err)
	}
	if err := db.MarkRead(ctx, "a-000"); err != nil {
		t.Fatal(err)
	}
	next, err := db.InboxPage(ctx, "a-000", "", 0)
	if err != nil || next.Unread != 24 || len(next.Items) == 0 || next.Items[0].Unread {
		t.Fatal("read status and count disagree", err)
	}
}
