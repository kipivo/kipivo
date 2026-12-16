package piworker

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

type capturePipe struct{ bytes.Buffer }

func (*capturePipe) Close() error { return nil }

func TestPolicyRejectsInvalidExchanges(t *testing.T) {
	for name, frame := range map[string]string{
		"wrong sequence":   `{"type":"decision","seq":2,"value":{}}`,
		"missing decision": `{"type":"decision","seq":1,"value":null}`,
		"unexpected probe": `{"type":"measure","seq":1,"value":{}}`,
		"dispatch":         `{"type":"tools","seq":1,"step":1,"calls":[{"id":"a","name":"fake"}]}`,
		"model":            `{"type":"model","seq":1,"step":1,"limit":2}`,
		"truncated":        `{"type":"decision"`,
		"extra":            `{"type":"decision","seq":1,"value":{},"step":1}`,
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			input := &capturePipe{}
			raw := fmt.Sprintf(`{"protocol":%d,%s`, contract.Version, frame[1:]) + "\n"
			w := &Session{ctx: ctx, cancel: cancel, timeout: time.Second, input: input, output: bufio.NewScanner(strings.NewReader(raw))}
			if err := w.Decide("label", struct{}{}, &struct{}{}, nil); !errors.Is(err, ErrProtocol) || ctx.Err() == nil {
				t.Fatal("did not abort a failed exchange")
			}
			if strings.Count(input.String(), "\n") != 1 {
				t.Fatal("request was replayed")
			}
		})
	}
}

// The actual Pi loop must be able to pause between turns for local counts
// without mixing those frames with tool results or creating another child.
func TestPolicySharesOnePiRun(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	w, err := Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	fit := func() {
		t.Helper()
		var result struct{ Start, View int }
		err := w.Decide("fit", map[string]any{"starts": []int{0, 2}, "views": 0, "capacity": 30}, &result, func(query json.RawMessage) (int, error) {
			var q struct{ Start int }
			if err := json.Unmarshal(query, &q); err != nil {
				return 0, err
			}
			if q.Start == 2 {
				return 30, nil
			}
			return 40, nil
		})
		if err != nil || result.Start != 2 || result.View != -1 {
			t.Fatal("invalid policy response", err)
		}
	}
	exchange := func(input map[string]any, kind string, step int) {
		t.Helper()
		frame, err := w.Next(input)
		if err != nil || frame.Type != kind || frame.Step != step {
			t.Fatalf("expected %s at step %d: %v", kind, step, err)
		}
	}
	fit()
	exchange(testSetup(2), "model", 1)
	exchange(testTurn(1), "tools", 1)
	exchange(map[string]any{"type": "results", "step": 1, "results": []string{"ok"}}, "model", 2)
	fit()
	exchange(testTurn(2), "tools", 2)
	exchange(map[string]any{"type": "results", "step": 2, "results": []string{"ok"}}, "limit", 2)
}

func TestFullLengthPiSession(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	w, err := Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	request := testSetup(contract.MaxTurns)
	for step := 1; step <= contract.MaxTurns; step++ {
		model, err := w.Next(request)
		if err != nil || model.Type != "model" || model.Step != step || model.Limit != contract.MaxTurns {
			t.Fatalf("expected model at step %d: %v", step, err)
		}
		if step == contract.MaxTurns {
			done, err := w.Next(map[string]any{"type": "turn", "step": step, "reason": "stop", "text": "done", "calls": []any{}})
			if err != nil || done.Type != "complete" || done.Step != step || w.cmd != nil {
				t.Fatalf("expected clean exit after %d turns: %v", step, err)
			}
			return
		}
		tools, err := w.Next(testTurn(step))
		if err != nil || tools.Type != "tools" || tools.Step != step || len(tools.Calls) != 1 || tools.Calls[0] != (ToolRef{fmt.Sprint(step), "echo"}) {
			t.Fatalf("unexpected tool dispatch at step %d: %v", step, err)
		}
		request = map[string]any{"type": "results", "step": step, "results": []string{"ok"}}
	}
}

func TestCancellationDuringPolicyProbe(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	w, err := Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	probes := 0
	err = w.Decide("fit", map[string]any{"starts": []int{0, 2}, "views": 0, "capacity": 1}, &struct{}{}, func(json.RawMessage) (int, error) {
		probes++
		cancel()
		return 5, nil
	})
	if err == nil || probes != 1 {
		t.Fatal("cancelled projection continued")
	}
}

func TestDefaultTurnLimitComesFromWorker(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	w, err := Open(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	frame, err := w.Next(testSetup(0))
	if err != nil || frame.Type != "model" || frame.Step != 1 || frame.Limit != 6 {
		t.Fatal("missing default model turn budget", err)
	}
}

func testSetup(limit int) map[string]any {
	return map[string]any{"type": "run", "limit": limit, "provider": "test", "model": "fixture", "window": 1024, "output": 32, "instructions": "",
		"messages": []any{map[string]string{"role": "user", "content": "test"}},
		"tools":    []any{map[string]any{"name": "echo", "description": "test", "parameters": map[string]string{"type": "object"}}}}
}

func testTurn(step int) map[string]any {
	return map[string]any{"type": "turn", "step": step, "reason": "tool_calls", "text": "", "calls": []any{map[string]any{"name": "echo", "id": fmt.Sprint(step), "type": "toolCall", "arguments": struct{}{}}}}
}

// A separate process allows exercising real pipe EOF, hung reads, and an
// exit failure even when the final frame looked successful.
func TestBrokenWorkerChild(t *testing.T) {
	mode := os.Getenv("KIPIVO_TEST_CHILD")
	if mode == "" {
		return
	}
	rd := bufio.NewScanner(os.Stdin)
	send := func(seq int, body string) {
		if !rd.Scan() {
			os.Exit(3)
		}
		fmt.Printf(`{"protocol":%d,"seq":%d,%s}`+"\n", contract.Version, seq, body)
	}
	send(1, `"type":"model","step":1,"limit":2`)
	send(2, `"type":"tools","step":1,"calls":[{"id":"1","name":"echo"}]`)
	if !rd.Scan() {
		os.Exit(3)
	}
	switch mode {
	case "hang":
		time.Sleep(20 * time.Second)
	case "crash":
		os.Exit(4)
	case "replay":
		fmt.Printf(`{"protocol":%d,"seq":2,"type":"tools","step":1,"calls":[{"id":"1","name":"echo"}]}`+"\n", contract.Version)
	case "wrong-version":
		fmt.Println(`{"protocol":0,"seq":3,"type":"model","step":2,"limit":2}`)
	case "torn":
		fmt.Printf(`{"protocol":%d,"seq":3,"type":"model","step":2,"limit":2}`, contract.Version)
	case "unclean":
		fmt.Printf(`{"protocol":%d,"seq":3,"type":"complete","step":1}`+"\n", contract.Version)
		os.Exit(5)
	}
	os.Exit(0)
}

func TestSessionFailureAfterToolIsTerminal(t *testing.T) {
	for _, mode := range []string{"crash", "hang", "replay", "wrong-version", "torn", "unclean"} {
		t.Run(mode, func(t *testing.T) {
			w, err := open(t.Context(), func(ctx context.Context) (*exec.Cmd, error) {
				cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestBrokenWorkerChild$")
				cmd.Env = []string{"KIPIVO_TEST_CHILD=" + mode}
				return cmd, nil
			}, 10*time.Second)
			if err != nil {
				t.Fatal(err)
			}
			defer w.Close()
			if frame, err := w.Next(testSetup(2)); err != nil || frame.Type != "model" {
				t.Fatal("missing first turn", err)
			}
			if frame, err := w.Next(testTurn(1)); err != nil || frame.Type != "tools" {
				t.Fatal("missing dispatch", err)
			}
			want := ErrProtocol
			if mode == "hang" {
				w.timeout = 100 * time.Millisecond
				want = ErrTimeout
			}
			_, err = w.Next(map[string]any{"type": "results", "step": 1, "results": []string{"ok"}})
			if !errors.Is(err, want) || w.ctx.Err() == nil {
				t.Fatal("expected terminal failure", err)
			}
			if _, err := w.Next(testSetup(2)); err == nil || w.seq != 3 {
				t.Fatal("reused failed worker")
			}
			w.Close()
			if w.cmd != nil {
				t.Fatal("worker not reaped")
			}
		})
	}
}
