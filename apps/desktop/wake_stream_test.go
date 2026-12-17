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

func TestScheduleWakeDelivery(t *testing.T) {
	for _, tt := range []struct {
		name             string
		ev               wake
		active           bool
		changes          int
		id, notification string
	}{
		{"silent result", wake{Owner: "owner", ScheduleChanged: "occ"}, true, 1, "occ", ""},
		{"notified result", wake{Owner: "owner", ScheduleChanged: "occ", Occurrence: "occ"}, true, 1, "occ", "owner:occ"},
		{"legacy daemon", wake{Owner: "owner", Occurrence: "occ"}, true, 1, "occ", "owner:occ"},
		{"inactive page", wake{Owner: "owner", ScheduleChanged: "occ", Occurrence: "occ"}, false, 0, "", "owner:occ"},
		{"lost events", wake{Owner: "owner", Refresh: true}, true, 1, "", ""},
		{"ordinary run", wake{Owner: "owner", RunID: "run"}, true, 0, "", ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var count int
			var id, notification string
			tt.ev.deliverSchedule(tt.active, func(value string) error { count++; id = value; return nil }, func(value string) { notification += value })
			if count != tt.changes || id != tt.id || notification != tt.notification {
				t.Fatal("unexpected schedule refresh or OS notification")
			}
		})
	}
}
