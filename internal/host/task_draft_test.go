package host

import (
	"strings"
	"testing"

	"kipivo/internal/agent"
)

func TestTaskDraftIsLiveOnly(t *testing.T) {
	var received []Event
	stream := agent.NewTranscript(func(e Event) error { received = append(received, e); return nil })
	run := tools{emit: stream.Add}
	send := func(raw string) string {
		v, err := run.handle(t.Context(), prefix+"1\tpropose_task\t\t"+raw)
		if err != nil {
			t.Fatal(err)
		}
		return strings.Split(v, "\t")[1]
	}
	for _, bad := range []string{
		`{"title":"T","goal":"read","kind":"daily","at":"09:00","worktree":true}`,
		`{"title":"T","goal":"read","kind":"daily","at":"09:00","provider":"x"}`,
		`{"title":"T","goal":"read","kind":"interval","interval":1}`,
		`{"title":"T","goal":"read","kind":"weekly","weekdays":[1,1],"at":"09:00"}`,
		`{"title":"T","goal":"read","kind":"daily","at":"25:00"}`,
		`{"title":"T","goal":"read","kind":"once","at":"09:00","date":"2026-02-29"}`,
	} {
		if send(bad) != "invalid" {
			t.Fatal("accepted malformed or privileged draft")
		}
	}
	const good = `{"title":"Report","goal":"read notes","kind":"weekdays","at":"09:00"}`
	run.background = true
	if send(good) != "invalid" || len(received) != 0 {
		t.Fatal("background task proposed a task")
	}
	run.background = false
	if send(good) != "ok" || send(good) != "invalid" || len(received) != 1 || received[0].Draft.Goal != "read notes" {
		t.Fatal("expected one live proposal")
	}
	if reply := stream.Reply(); reply.Answer != "" || len(reply.Steps) != 0 {
		t.Fatal("saved suggestion as model output")
	}
}

func TestTaskDraftSupportsRelativeInMinutes(t *testing.T) {
	var received []Event
	stream := agent.NewTranscript(func(e Event) error { received = append(received, e); return nil })
	run := tools{emit: stream.Add}
	send := func(raw string) string {
		v, err := run.handle(t.Context(), prefix+"1\tpropose_task\t\t"+raw)
		if err != nil {
			t.Fatal(err)
		}
		return strings.Split(v, "\t")[1]
	}
	for _, bad := range []string{
		`{"title":"T","goal":"weather","kind":"once","inMinutes":0}`,
		`{"title":"T","goal":"weather","kind":"once","inMinutes":-1}`,
		`{"title":"T","goal":"weather","kind":"once","inMinutes":2,"at":"09:00"}`,
		`{"title":"T","goal":"weather","kind":"daily","inMinutes":2,"at":"09:00"}`,
	} {
		if send(bad) != "invalid" {
			t.Fatalf("accepted invalid inMinutes draft: %s", bad)
		}
	}
	if got := send(`{"title":"Weather","goal":"check Beijing weather","kind":"once","inMinutes":2}`); got != "ok" {
		t.Fatalf("expected ok for relative once task, got %q", got)
	}
	if len(received) != 1 || received[0].Draft == nil || received[0].Draft.Date == "" || len(received[0].Draft.At) != 5 {
		t.Fatalf("unexpected draft: %+v", received)
	}
}
