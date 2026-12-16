package piworker

import (
	"bufio"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// Exercise the actual upstream loop. A call rejected by Pi's schema must not
// produce a tool frame, and a valid call can only be followed by one next turn.
func TestPiProtocol(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	t.Setenv("KIPIVO_PI_API_KEY", "fixture-only")
	cmd, err := Command(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range cmd.Env {
		if strings.HasPrefix(v, "KIPIVO_PI_API_KEY=") {
			t.Fatal("credential inherited")
		}
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cancel(); _ = cmd.Wait() }()
	lines := bufio.NewScanner(stdout)
	exchange := func(input, kind, id string) {
		t.Helper()
		if _, err := stdin.Write([]byte(input + "\n")); err != nil {
			t.Fatal(err)
		}
		var frame struct{ Type, ID string }
		if !lines.Scan() || json.Unmarshal(lines.Bytes(), &frame) != nil || frame.Type != kind || frame.ID != id {
			t.Fatalf("expected Pi event %s, received %s", kind, frame.Type)
		}
	}
	exchange(`{"protocol":2,"type":"run","limit":3,"provider":"test","model":"fixture","window":1024,"output":32,"instructions":"","messages":[{"role":"user","content":"test"}],"tools":[{"name":"echo","description":"test","parameters":{"type":"object","required":["text"],"properties":{"text":{"type":"string"}}}}]}`, "model", "")
	exchange(`{"reason":"tool_calls","text":"","calls":[{"type":"toolCall","id":"invalid","name":"echo","arguments":{}},{"type":"toolCall","id":"valid","name":"echo","arguments":{"text":"test"}}]}`, "tool", "valid")
	exchange(`{"text":"result"}`, "model", "")
	exchange(`{"reason":"stop","text":"done","calls":[]}`, "complete", "")
}

func TestCancelledCommandDoesNotPrepareWorker(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if cmd, err := Command(ctx); err != context.Canceled || cmd != nil {
		t.Fatal("cancelled run prepared a worker", err)
	}
}
