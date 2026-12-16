package main

import (
	"testing"
	"time"
)

func TestIndependentWatchCursors(t *testing.T) {
	feed := newWakeStream()
	start, err := feed.next(t.Context(), "a", wakeCursor{})
	if err != nil || !start.Refresh {
		t.Fatal("no initial reconciliation")
	}
	results := make(chan wake, 2)
	for range 2 {
		go func() {
			ev, e := feed.next(t.Context(), "a", start.Cursor)
			if e != nil {
				t.Error(e)
			}
			results <- ev
		}()
	}
	feed.publish(wake{Owner: "a", RunID: "r", Seq: 1})
	var last wake
	for range 2 {
		select {
		case last = <-results:
			if last.Seq != 1 || last.RunID != "r" {
				t.Fatal("watchers competed for a wake")
			}
		case <-time.After(2 * time.Second):
			t.Fatal("missed wake")
		}
	}
	for i := int64(2); i <= 132; i++ {
		feed.publish(wake{Owner: "a", RunID: "r", Seq: i})
	}
	slow, err := feed.next(t.Context(), "a", last.Cursor)
	if err != nil || !slow.Refresh || slow.RunID != "" {
		t.Fatal("lost wake never reconciled")
	}
	feed.publish(wake{Owner: "a", Occurrence: "occ"})
	fast, err := feed.next(t.Context(), "a", slow.Cursor)
	if err != nil || fast.Occurrence != "occ" {
		t.Fatal("cursor after gap")
	}
	feed.close()
	if _, err := feed.next(t.Context(), "a", slow.Cursor); err == nil {
		t.Fatal("closed mount served history")
	}
	newer := newWakeStream()
	defer newer.close()
	ev, err := newer.next(t.Context(), "b", slow.Cursor)
	if err != nil || !ev.Refresh || ev.Owner != "b" || ev.Occurrence != "" || ev.Cursor.Mount == slow.Cursor.Mount {
		t.Fatal("stale mount")
	}
}
