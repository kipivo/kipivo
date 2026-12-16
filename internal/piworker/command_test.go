package piworker

import (
	"bufio"
	"bytes"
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
	seq := 0
	exchange := func(input, kind string) Frame {
		t.Helper()
		var body map[string]any
		if err := json.Unmarshal([]byte(input), &body); err != nil {
			t.Fatal(err)
		}
		seq++
		body["protocol"], body["seq"] = contract.Version, seq
		if err := json.NewEncoder(stdin).Encode(body); err != nil {
			t.Fatal(err)
		}
		if !lines.Scan() {
			t.Fatalf("no reply to request %d", seq)
		}
		frame, err := decodeFrame(lines.Bytes(), seq)
		if err != nil || frame.Type != kind {
			t.Fatalf("expected Pi event %s, received %s: %v", kind, frame.Type, err)
		}
		return frame
	}
	exchange(`{"type":"run","limit":3,"provider":"test","model":"fixture","window":1024,"output":32,"instructions":"","messages":[{"role":"user","content":"test"}],"tools":[{"name":"echo","description":"test","parameters":{"type":"object","required":["text"],"properties":{"text":{"type":"string"}}}}]}`, "model")
	frame := exchange(`{"type":"turn","step":1,"reason":"tool_calls","text":"","calls":[{"type":"toolCall","id":"invalid","name":"echo","arguments":{}},{"type":"toolCall","id":"valid","name":"echo","arguments":{"text":"test"}}]}`, "tools")
	if len(frame.Calls) != 1 || frame.Calls[0] != (ToolRef{"valid", "echo"}) {
		t.Fatal("unexpected tool dispatch")
	}
	exchange(`{"type":"results","step":1,"results":["result"]}`, "model")
	exchange(`{"type":"turn","step":2,"reason":"stop","text":"done","calls":[]}`, "complete")
}

func TestWorkerRejectsStaleRequest(t *testing.T) {
	for _, mode := range []string{"version", "sequence", "replayed-results", "wrong-step"} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			cmd, err := Command(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var input bytes.Buffer
			write := func(request map[string]any, version, seq int) {
				t.Helper()
				request["protocol"], request["seq"] = version, seq
				if err := json.NewEncoder(&input).Encode(request); err != nil {
					t.Fatal(err)
				}
			}
			var expected []string
			switch mode {
			case "version":
				write(testSetup(2), contract.Version-1, 1)
			case "sequence":
				write(testSetup(2), contract.Version, 2)
			default:
				write(testSetup(2), contract.Version, 1)
				write(testTurn(1), contract.Version, 2)
				seq, step := 2, 1
				if mode == "wrong-step" {
					seq, step = 3, 2
				}
				write(map[string]any{"type": "results", "step": step, "results": []string{"ok"}}, contract.Version, seq)
				expected = []string{"model", "tools"}
			}
			cmd.Stdin = &input
			output, err := cmd.Output()
			if err == nil || ctx.Err() != nil || cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 1 {
				t.Fatal("worker did not terminate on invalid input", err)
			}
			lines := bufio.NewScanner(bytes.NewReader(output))
			for i, kind := range expected {
				if !lines.Scan() {
					t.Fatal("missing valid exchange", kind)
				}
				frame, err := decodeFrame(lines.Bytes(), i+1)
				if err != nil || frame.Type != kind {
					t.Fatal("invalid exchange", err)
				}
			}
			if lines.Scan() || lines.Err() != nil {
				t.Fatal("worker continued after invalid input")
			}
		})
	}
}

func TestCancelledCommandDoesNotPrepareWorker(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if cmd, err := Command(ctx); err != context.Canceled || cmd != nil {
		t.Fatal("cancelled run prepared a worker", err)
	}
}
