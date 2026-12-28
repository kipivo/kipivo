package agent

import (
	"errors"
	"reflect"
	"strings"
	"testing"
)

func TestTranscriptWithAndWithoutListener(t *testing.T) {
	var sent []Event
	live := NewTranscript(func(e Event) error {
		sent = append(sent, e)
		return nil
	})
	task := NewTranscript(nil)
	if task.Reply().Steps == nil {
		t.Fatal("an empty activity list must encode as an array")
	}
	change := Event{Type: "change", Text: "demo.ts", Counted: true, Added: 2}
	done := Event{Type: "step", Sequence: 1, Kind: "read", Status: "succeeded"}
	usage := Event{Type: "usage", Used: 12, Window: 512, Estimated: true}
	updates := []Event{
		{Type: "message", Text: "draft"},
		{Type: "step", Sequence: 1, Kind: "read", Status: "running"},
		change, done,
		{Type: "replace", Text: "new"},
		{Type: "delta", Text: " answer"},
		usage,
	}
	for _, event := range updates {
		for _, stream := range []*Transcript{live, task} {
			if err := stream.Add(event); err != nil {
				t.Fatal(err)
			}
		}
	}
	want := Reply{Answer: "new answer", Steps: []Event{done, change}, Usage: usage}
	if !reflect.DeepEqual(live.Reply(), want) || !reflect.DeepEqual(task.Reply(), want) {
		t.Fatal("foreground and detached streams must keep the same text, step order and usage")
	}
	if len(sent) != len(updates) || sent[0].Type != "delta" || sent[1].Status != "running" || sent[3] != done {
		t.Fatal("the listener must see each transition even when the final reply merges steps")
	}
}

func TestTranscriptKeepsPartialReplyOnDeliveryFailure(t *testing.T) {
	closed := errors.New("closed")
	tr := NewTranscript(func(Event) error { return closed })
	if err := tr.Add(Event{Type: "delta", Text: "partial"}); err != closed || tr.Reply().Answer != "partial" {
		t.Fatal("delivery errors must reach the adapter without losing the partial reply")
	}
}

func TestEventLimitAndPrivacy(t *testing.T) {
	var sent Event
	tr := NewTranscript(func(e Event) error { sent = e; return nil })
	for _, event := range []Event{
		{Type: "started"},
		{Type: "step", Status: "running"},
		{Type: "step", Sequence: 1, Status: "unknown"},
	} {
		if err := tr.Add(event); err != ErrWorker || sent.Type != "" {
			t.Fatalf("unexpected delivery of invalid %s event", event.Type)
		}
	}
	if err := tr.Add(Event{Type: "compacting", Text: "private-detail"}); err != nil || sent != (Event{Type: "compacting"}) {
		t.Fatal("leaked compaction details")
	}
	if err := tr.Add(Event{Type: "step", Kind: "private-name", Text: "private-title", Sequence: 1, Status: "running"}); err != nil || sent.Text != "" || sent.Kind != "tool" {
		t.Fatal("unexpected public step")
	}
	if err := tr.Add(Event{Type: "usage", Text: "private-detail", Used: 20, Window: 200, CacheRead: 8, Compactions: 1, Masked: 2}); err != nil || sent.Text != "" || sent.Used != 20 || sent.CacheRead != 8 || sent.Compactions != 1 || sent.Masked != 2 {
		t.Fatal("unexpected public usage")
	}
	if tr.Add(Event{Type: "delta", Text: strings.Repeat("x", 2<<20+1)}) != ErrLimit || tr.Reply().Answer != "" {
		t.Fatal("response limit failed")
	}
}

func TestFinishRejectsEmptySuccessAndPreservesPartialFailure(t *testing.T) {
	for _, tc := range []struct {
		text        string
		cause, want error
	}{
		{" \n", nil, ErrWorker}, {"ok", nil, nil}, {"partial", ErrLimit, ErrLimit}, {"", ErrStopped, ErrStopped},
	} {
		stream := NewTranscript(nil)
		if err := stream.Add(Event{Type: "delta", Text: tc.text}); err != nil {
			t.Fatal(err)
		}
		reply, err := stream.Finish(tc.cause)
		if reply.Answer != tc.text || err != tc.want {
			t.Fatal("completion lost partial output or changed the error")
		}
	}
}
