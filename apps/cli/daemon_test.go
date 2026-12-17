//go:build darwin || linux

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/localrpc"
)

type printedID struct {
	bytes.Buffer
	printed atomic.Bool
}

func (p *printedID) Write(data []byte) (int, error) {
	n, err := p.Buffer.Write(data)
	p.printed.Store(true)
	return n, err
}

func TestDaemonRunExposesReceiptBeforeSubmission(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	root := t.TempDir()
	ready, done := make(chan struct{}), make(chan error, 1)
	var printed printedID
	var outcome atomic.Int32
	calls := make(chan localrpc.Request, 5)
	go func() {
		done <- localrpc.Serve(ctx, root, func(_ context.Context, r localrpc.Request) (any, error) {
			if r.Method == "status" {
				return localrpc.Status{Owner: "test"}, nil
			}
			if r.Method == "run" && !printed.printed.Load() {
				t.Error("sent intent before printing recovery id")
			}
			switch outcome.Load() {
			case 1:
				return nil, apperr.New(apperr.CodeRunInterrupted, "daemon.unknown_receipt")
			case 2:
				return nil, apperr.New(apperr.CodeRequestConflict, "chat.request_conflict")
			case 3:
				return nil, localrpc.ErrUnavailable
			}
			calls <- r
			return map[string]string{"runId": "example"}, nil
		}, func() { close(ready) })
	}()
	select {
	case <-ready:
	case err := <-done:
		cancel()
		t.Fatal(err)
	}
	defer func() {
		cancel()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	execute := func(stderr io.Writer, cmd string, options ...string) int {
		t.Helper()
		args := []string{cmd, "-data-dir", root}
		if cmd == "run" {
			args = append(args, "-bot", "bot", "-model", "model", "-provider", "provider", "-token-limit", "3000")
		}
		return daemonCommand(ctx, append(args, options...), strings.NewReader("local text"), io.Discard, stderr)
	}
	if code := execute(&printed, "run"); code != 0 {
		t.Fatal(code)
	}
	id := strings.TrimSpace(strings.TrimPrefix(printed.String(), "Request ID: "))
	if _, err := uuid.Parse(id); err != nil {
		t.Fatal("invalid client id")
	}
	for _, cmd := range []string{"run", "receipt"} {
		if code := execute(io.Discard, cmd, "-request-id", id); code != 0 {
			t.Fatal(cmd, code)
		}
	}
	for _, invalid := range []string{"", "wrong"} {
		if code := execute(io.Discard, "run", "-request-id", invalid); code != 2 {
			t.Fatal("unsafe retry")
		}
	}
	if len(calls) != 3 {
		t.Fatal("unexpected mutation")
	}
	for _, method := range []string{"run", "retry", "receipt"} {
		r := <-calls
		if r.Owner != "test" || r.Method != method || len(r.Args) != 1 {
			t.Fatal("incorrect RPC", method)
		}
		if method == "receipt" {
			var key string
			if json.Unmarshal(r.Args[0], &key) != nil || key != id {
				t.Fatal("receipt must only send ID")
			}
			continue
		}
		var req localrpc.Run
		if json.Unmarshal(r.Args[0], &req) != nil || req.RequestID != id || req.TokenLimit != 3000 || req.Provider != "provider" || req.Model != "model" || req.Bot != "bot" {
			t.Fatal("changed intent")
		}
	}
	for i, tc := range []struct {
		cmd, hint string
	}{
		{"receipt", "Outcome unknown"},
		{"run", "No new run was started"},
		{"run", "daemon receipt -request-id"},
	} {
		outcome.Store(int32(i + 1))
		var message bytes.Buffer
		var flags []string
		if i != 2 {
			flags = []string{"-request-id", id}
		}
		if code := execute(&message, tc.cmd, flags...); code != 1 || !strings.Contains(message.String(), tc.hint) || strings.Contains(message.String(), "local text") {
			t.Fatal("missing recovery guidance", i, code)
		}
	}
}

func TestDaemonTasksPreservesArrayOutput(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	root := t.TempDir()
	ready, done := make(chan struct{}), make(chan error, 1)
	go func() {
		done <- localrpc.Serve(ctx, root, func(_ context.Context, r localrpc.Request) (any, error) {
			if r.Method == "status" {
				return localrpc.Status{Owner: "profile"}, nil
			}
			if r.Method != "Automations.InboxPage" || r.Owner != "profile" || len(r.Args) != 3 || string(r.Args[0]) != `""` || string(r.Args[1]) != `""` || string(r.Args[2]) != "0" {
				return nil, localrpc.ErrUnavailable
			}
			return map[string]any{"items": []map[string]string{{"id": "sample"}}, "unread": 3, "hasMore": true}, nil
		}, func() { close(ready) })
	}()
	select {
	case <-ready:
	case err := <-done:
		t.Fatal(err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	var output, stderr bytes.Buffer
	code := daemonCommand(ctx, []string{"tasks", "-data-dir", root}, strings.NewReader(""), &output, &stderr)
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if code != 0 || output.String() != `[{"id":"sample"}]`+"\n" {
		t.Fatalf("tasks: code=%d stderr=%s", code, stderr.String())
	}
}
