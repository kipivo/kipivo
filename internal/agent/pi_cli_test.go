package agent

import (
	"bufio"
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
)

const (
	ack     = `{"type":"response","command":"prompt","success":true,"id":"one"}`
	settled = `{"type":"agent_settled","aborted":false}`
	final   = `{"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[{"type":"thinking","text":"private"},{"type":"text","text":"ok"}]}}`
)

func TestPiCLIRetryAndPromptBoundary(t *testing.T) {
	frames := []string{
		`{"type":"response","command":"prompt","id":"stale","success":false}`,
		`{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"draft"}}`,
		`{"type":"message_end","message":{"role":"assistant","stopReason":"error"}}`,
		`{"type":"message_end","message":{"role":"user","content":"private"}}`,
		`{"type":"tool_execution_start","toolName":"find","toolCallId":"a"}`,
		`{"type":"tool_execution_end","toolName":"find","toolCallId":"a","isError":true}`,
		final, settled, ack,
		strings.Replace(ack, "one", "two", 1),
		`{"type":"tool_execution_start","toolName":"ls","toolCallId":"b"}`,
		final, settled,
	}
	lines := bufio.NewScanner(strings.NewReader(strings.Join(frames, "\n")))
	var events []Event
	send := func(e Event) error { events = append(events, e); return nil }
	if err := ReadPiCLI(t.Context(), lines, "one", send); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(events, []Event{
		{Type: "delta", Text: "draft"}, {Type: "replace"},
		{Type: "step", Kind: "search", Status: "running", Sequence: 1},
		{Type: "step", Kind: "search", Status: "failed", Sequence: 1},
		{Type: "replace", Text: "ok"},
	}) {
		t.Fatal("retry, privacy or message boundary changed")
	}
	events = nil
	if err := ReadPiCLI(t.Context(), lines, "two", send); err != nil || len(events) != 2 || events[0].Sequence != 1 || events[1].Text != "ok" {
		t.Fatal("second prompt lost data or inherited tool IDs")
	}
}

func TestPiCLIRejectsIncompleteReplies(t *testing.T) {
	for _, frames := range [][]string{
		{ack, final}, {final, settled}, {ack, settled}, {ack, final, `{"type":"agent_settled"}`},
		{ack, `{"type":"response","command":"parse"}`, final, settled},
		{strings.Replace(ack, "true", "false", 1), final, settled},
		{ack, `{}`, final, settled},
	} {
		lines := bufio.NewScanner(strings.NewReader(strings.Join(frames, "\n")))
		if err := ReadPiCLI(t.Context(), lines, "one", func(Event) error { return nil }); err != ErrCLI {
			t.Fatal("accepted malformed or incomplete stream")
		}
	}
}

func TestPiCLIStopsAtDeliveryFailure(t *testing.T) {
	closed := errors.New("closed")
	lines := bufio.NewScanner(strings.NewReader(strings.Join([]string{ack, final, settled}, "\n")))
	if err := ReadPiCLI(t.Context(), lines, "one", func(Event) error { return closed }); err != closed || !lines.Scan() || lines.Text() != settled {
		t.Fatal("continued after delivery failed")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	for _, tc := range []struct {
		ctx context.Context
		end string
	}{{ctx, settled}, {t.Context(), strings.Replace(settled, "false", "true", 1)}} {
		lines := bufio.NewScanner(strings.NewReader(strings.Join([]string{ack, final, tc.end}, "\n")))
		if err := ReadPiCLI(tc.ctx, lines, "one", func(Event) error { return nil }); err != ErrStopped {
			t.Fatal("lost cancellation")
		}
	}
}
