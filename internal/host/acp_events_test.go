package host

import (
	"context"
	"slices"
	"strings"
	"sync"
	"testing"

	acp "github.com/coder/acp-go-sdk"
)

func notifyACP(t *testing.T, a *externalAgent, id acp.SessionId, updates ...acp.SessionUpdate) {
	t.Helper()
	for _, update := range updates {
		if err := a.SessionUpdate(t.Context(), acp.SessionNotification{SessionId: id, Update: update}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestACPPublicEvents(t *testing.T) {
	var got []Event
	p := &acpPrompt{ctx: t.Context(), steps: make(map[acp.ToolCallId]int)}
	p.emit = func(e Event) error { got = append(got, e); return nil }
	a := &externalAgent{id: "one", prompt: p}
	longID := acp.ToolCallId(strings.Repeat("x", 1024))
	notifyACP(t, a, "other", acp.StartToolCall("ignored", "private"), acp.UpdateAgentMessageText("ignored"))
	notifyACP(t, a, "one",
		acp.UpdateAgentThoughtText("private"),
		acp.UpdateUserMessageText("private"),
		acp.UpdateAgentMessage(acp.ImageBlock("AA==", "image/png")),
		acp.UpdatePlan(),
		acp.StartToolCall("", "ignored"),
		acp.UpdateToolCall(longID+"x"),
		acp.UpdateAgentMessageText("first "),
		acp.StartToolCall("A", "private", acp.WithStartRawInput("private")),
		acp.UpdateToolCall(longID, acp.WithUpdateStatus(acp.ToolCallStatusFailed)),
		acp.UpdateToolCall("A", acp.WithUpdateRawOutput("private")),
		acp.UpdateToolCall("A", acp.WithUpdateStatus(acp.ToolCallStatusCompleted)),
		acp.StartToolCall("B", "private", acp.WithStartStatus(acp.ToolCallStatusCompleted)),
		acp.UpdateAgentMessageText("second"),
	)
	want := []Event{
		{Type: "delta", Text: "first "},
		{Type: "step", Kind: "tool", Sequence: 1, Status: "running"},
		{Type: "step", Kind: "tool", Sequence: 2, Status: "failed"},
		{Type: "step", Kind: "tool", Sequence: 1, Status: "running"},
		{Type: "step", Kind: "tool", Sequence: 1, Status: "succeeded"},
		{Type: "step", Kind: "tool", Sequence: 3, Status: "succeeded"},
		{Type: "delta", Text: "second"},
	}
	if !slices.Equal(got, want) {
		t.Fatalf("unexpected public ACP events, received %d", len(got))
	}
}

func TestACPIgnoresInactivePrompts(t *testing.T) {
	a := &externalAgent{id: "one"}
	message := acp.UpdateAgentMessageText("late")
	notifyACP(t, a, a.id, message)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	a.prompt = &acpPrompt{ctx: ctx, emit: func(Event) error {
		t.Fatal("sent an event after cancellation")
		return nil
	}}
	notifyACP(t, a, a.id, message)
}

func TestACPLatchesEmissionFailure(t *testing.T) {
	kills, calls := 0, 0
	a := &externalAgent{
		child: &child{kill: func() { kills++ }},
		id:    "one",
		prompt: &acpPrompt{ctx: t.Context(), emit: func(Event) error {
			calls++
			return errLimit
		}},
	}
	var updates sync.WaitGroup
	for range 12 {
		updates.Go(func() {
			n := acp.SessionNotification{SessionId: a.id, Update: acp.UpdateAgentMessageText("fixture")}
			if err := a.SessionUpdate(t.Context(), n); err != nil {
				t.Error(err)
			}
		})
	}
	updates.Wait()
	if calls != 1 || kills != 1 || a.prompt.failure != errLimit {
		t.Fatal("the first delivery error must stop the agent once and survive later updates")
	}
	if _, cancel, err := a.requestContext(t.Context(), a.id); err != errAccess {
		if cancel != nil {
			cancel()
		}
		t.Fatal("a failed prompt still allowed client services")
	}
	prompt := a.prompt
	a.setPrompt(nil)
	if err := prompt.result(acp.PromptResponse{}, errACP); err != errLimit {
		t.Fatal("a process exit masked the delivery error")
	}
}
