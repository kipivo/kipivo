package piworker

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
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
		"dispatch":         `{"type":"tool","seq":1,"value":{}}`,
		"model":            `{"type":"model","seq":1,"value":{}}`,
		"truncated":        `{"type":"decision"`,
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			input := &capturePipe{}
			w := &Session{ctx: ctx, cancel: cancel, input: input, output: bufio.NewScanner(strings.NewReader(frame))}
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
	exchange := func(raw, kind string, step int) {
		t.Helper()
		if err := w.Send(json.RawMessage(raw)); err != nil {
			t.Fatal(err)
		}
		var frame struct {
			Type string
			Step int
		}
		if err := w.Read(&frame); err != nil || frame.Type != kind || frame.Step != step {
			t.Fatalf("expected %s at step %d", kind, step)
		}
	}
	fit()
	exchange(`{"protocol":2,"type":"run","limit":2,"provider":"test","model":"fixture","window":1024,"output":32,"instructions":"","messages":[{"role":"user","content":"test"}],"tools":[{"name":"echo","description":"test","parameters":{"type":"object"}}]}`, "model", 1)
	exchange(`{"reason":"tool_calls","text":"","calls":[{"type":"toolCall","id":"one","name":"echo","arguments":{}}]}`, "tool", 0)
	exchange(`{"text":"ok"}`, "model", 2)
	fit()
	exchange(`{"reason":"tool_calls","text":"","calls":[{"type":"toolCall","id":"two","name":"echo","arguments":{}}]}`, "tool", 0)
	exchange(`{"text":"ok"}`, "limit", 2)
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
	if err = w.Send(json.RawMessage(`{"protocol":2,"type":"run","limit":0,"provider":"test","model":"fixture","window":1024,"output":32,"instructions":"","messages":[{"role":"user","content":"test"}],"tools":[]}`)); err != nil {
		t.Fatal(err)
	}
	var frame struct {
		Type        string
		Step, Limit int
	}
	if err = w.Read(&frame); err != nil || frame.Type != "model" || frame.Step != 1 || frame.Limit != 6 {
		t.Fatal("missing default model turn budget", err)
	}
}
