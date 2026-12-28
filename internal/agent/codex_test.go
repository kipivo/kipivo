package agent

import (
	"bufio"
	"slices"
	"strings"
	"testing"
)

const (
	codexStart = `{"type":"thread.started","thread_id":"aB-12"}`
	codexReply = `{"type":"item.completed","item":{"type":"agent_message","text":" first "}}`
	codexDone  = `{"type":"turn.completed"}`
)

func codexLines(frames ...string) *bufio.Scanner {
	return bufio.NewScanner(strings.NewReader(strings.Join(frames, "\n")))
}

func TestCodexPublicEvents(t *testing.T) {
	lines := codexLines(
		codexStart,
		`{"type":"turn.started"}`,
		`{"type":"item.started","item":{"type":"agent_message","text":"draft"}}`,
		`{"type":"item.completed","item":{"type":"reasoning","text":"private"}}`,
		`{"type":"item.completed","item":{"type":"agent_message","text":" \t"}}`,
		`{"type":"item.started","item":{"id":"A","type":"web_search","query":"private"}}`,
		`{"type":"item.completed","item":{"id":"B","type":"file_change","status":"declined"}}`,
		codexReply,
		`{"type":"item.completed","item":{"id":"A","type":"web_search"}}`,
		`{"type":"item.completed","item":{"id":"C","type":"command_execution","status":"failed","aggregated_output":"private"}}`,
		`{"type":"item.completed","item":{"id":"D","type":"mcp_tool_call"}}`,
		`{"type":"item.started","item":{"id":"E","type":"collab_tool_call"}}`,
		`{"type":"item.completed","item":{"type":"agent_message","text":"second"}}`,
		codexDone,
	)
	var got []Event
	thread, err := ReadCodex(lines, func(e Event) error { got = append(got, e); return nil })
	want := []Event{
		{Type: "step", Kind: "web_search", Sequence: 1, Status: "running"},
		{Type: "step", Kind: "edit", Sequence: 2, Status: "failed"},
		{Type: "delta", Text: " first "},
		{Type: "step", Kind: "web_search", Sequence: 1, Status: "succeeded"},
		{Type: "step", Kind: "command_execution", Sequence: 3, Status: "failed"},
		{Type: "step", Kind: "mcp_tool_call", Sequence: 4, Status: "succeeded"},
		{Type: "step", Kind: "collab_tool_call", Sequence: 5, Status: "running"},
		{Type: "delta", Text: "\n\nsecond"},
	}
	if err != nil || thread != "aB-12" || !slices.Equal(got, want) {
		t.Fatalf("unexpected thread or event sequence: %v, %d events", err, len(got))
	}
}

func TestCodexRequiresCompleteStream(t *testing.T) {
	for name, lines := range map[string]*bufio.Scanner{
		"missing thread": codexLines(codexReply, codexDone),
		"bad thread":     codexLines(`{"type":"thread.started","thread_id":"-a"}`, codexReply, codexDone),
		"second thread":  codexLines(codexStart, codexStart, codexReply, codexDone),
		"no answer":      codexLines(codexStart, codexDone),
		"missing end":    codexLines(codexStart, codexReply),
		"failed":         codexLines(codexStart, codexReply, `{"type":"turn.failed"}`, codexDone),
		"no type":        codexLines(codexStart, codexReply, codexDone, `{}`),
		"malformed":      codexLines(codexStart, codexReply, codexDone, `{`),
		"scanner error":  codexLines(codexStart, codexReply, codexDone, strings.Repeat("x", bufio.MaxScanTokenSize+1)),
	} {
		t.Run(name, func(t *testing.T) {
			thread, err := ReadCodex(lines, func(Event) error { return nil })
			if err != ErrCLI || thread != "" {
				t.Fatalf("invalid stream returned a usable thread or wrong error: %v", err)
			}
		})
	}
}

func TestCodexStopsAtFirstEmissionError(t *testing.T) {
	for _, frame := range []string{codexReply, `{"type":"item.started","item":{"id":"a","type":"file_change"}}`} {
		lines := codexLines(codexStart, frame, codexReply, codexDone)
		calls := 0
		thread, err := ReadCodex(lines, func(Event) error { calls++; return ErrStopped })
		if err != ErrStopped || thread != "" || calls != 1 || !lines.Scan() || lines.Text() != codexReply {
			t.Fatal("callback error must stop the stream without retaining a thread")
		}
	}
}
