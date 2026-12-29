package corews

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo/internal/testcore"
)

func testClient(t *testing.T) *Client {
	t.Helper()
	c := NewClient(NewLauncher(Config{Binary: testcore.Binary(t), DataDir: t.TempDir()}))
	t.Cleanup(func() {
		if err := c.Close(); err != nil {
			t.Error(err)
		}
	})
	return c
}

func waitFor[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for core")
		var zero T
		return zero
	}
}

func fixtureSearchSpec() ToolSpec {
	return ToolSpec{Name: "web_search", Description: "Look up public information", Parameters: ToolSchema{
		Type: "object", Required: []string{"query"}, Properties: map[string]ToolField{"query": {Type: "string"}},
	}}
}

func requestSearch(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/event-stream")
	fmt.Fprint(w, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"same","function":{"name":"web_search","arguments":"{\"query\":\"fixture\"}"}}]}}]}`+"\n\ndata: [DONE]\n\n")
}

func TestConcurrentTurnsDeliverBrokerResultsToTheirOwnRun(t *testing.T) {
	c := testClient(t)
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct{ Role, Content string }
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Messages) == 0 {
			t.Error("invalid provider request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		last := req.Messages[len(req.Messages)-1]
		if last.Role != "tool" {
			requestSearch(w)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, `data: {"choices":[{"delta":{"content":%q}}]}`+"\n\ndata: [DONE]\n\n", last.Content)
	}))
	defer llm.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	firstStarted := make(chan struct{})
	releaseFirst := make(chan struct{})
	start := func(id string) <-chan error {
		result := make(chan error, 1)
		go func() {
			req := fixtureTurn(id, llm.URL)
			req.BrokerTools = []ToolSpec{fixtureSearchSpec()}
			reply, err := c.RunTurn(ctx, req, func(ctx context.Context, name string, _ json.RawMessage) (string, error) {
				if name != "web_search" {
					return "", errors.New("unexpected broker tool")
				}
				// A broker may need the same socket to compute a diff or query metadata.
				if _, err := c.Hello(ctx); err != nil {
					return "", err
				}
				if id == "first" {
					close(firstStarted)
					select {
					case <-releaseFirst:
					case <-ctx.Done():
						return "", ctx.Err()
					}
				}
				return id, nil
			}, func(event TurnEvent) error {
				if event.RunID != id {
					return errors.New("crossed run streams")
				}
				return nil
			})
			if err == nil && reply != id {
				err = errors.New("wrong broker result")
			}
			result <- err
		}()
		return result
	}
	first := start("first")
	waitFor(t, firstStarted)
	if _, err := c.RunTurn(ctx, fixtureTurn("first", llm.URL), nil, nil); err == nil {
		t.Error("duplicate turn accepted")
	}
	if err := waitFor(t, start("second")); err != nil {
		t.Fatal(err)
	}
	close(releaseFirst)
	if err := waitFor(t, first); err != nil {
		t.Fatal(err)
	}
}

func TestTurnCancellationReleasesActiveBroker(t *testing.T) {
	c := testClient(t)
	var requests atomic.Int32
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		requestSearch(w)
	}))
	defer llm.Close()
	for _, mode := range []string{"stop", "disconnect"} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			started := make(chan struct{})
			released := make(chan struct{})
			result := make(chan error, 1)
			req := fixtureTurn(mode, llm.URL)
			req.BrokerTools = []ToolSpec{fixtureSearchSpec()}
			go func() {
				_, err := c.RunTurn(ctx, req, func(ctx context.Context, _ string, _ json.RawMessage) (string, error) {
					close(started)
					defer close(released)
					<-ctx.Done()
					return "", ctx.Err()
				}, nil)
				result <- err
			}()
			waitFor(t, started)
			if mode == "stop" {
				cancel()
			} else {
				c.mu.Lock()
				conn := c.conn
				c.mu.Unlock()
				_ = conn.CloseNow()
			}
			if err := waitFor(t, result); err == nil {
				t.Error("interrupted turn succeeded")
			}
			select {
			case <-released:
			default:
				t.Error("turn returned with broker still active")
			}
			if _, err := c.Hello(t.Context()); err != nil {
				t.Fatal(err)
			}
		})
	}
	if requests.Load() != 2 {
		t.Fatalf("provider requests = %d, want 2", requests.Load())
	}
}

func TestTurnStopsPendingHTTPBodyOnCancellationOrDeliveryFailure(t *testing.T) {
	c := testClient(t)
	for _, mode := range []string{"error-body", "event-sink"} {
		t.Run(mode, func(t *testing.T) {
			started := make(chan struct{})
			released := make(chan struct{})
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if mode == "error-body" {
					w.WriteHeader(http.StatusBadRequest)
					fmt.Fprint(w, "partial")
				} else {
					w.Header().Set("Content-Type", "text/event-stream")
					fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"partial"}}]}`+"\n\n")
				}
				w.(http.Flusher).Flush()
				close(started)
				select {
				case <-r.Context().Done():
					close(released)
				case <-t.Context().Done():
				}
			}))
			t.Cleanup(llm.Close)
			defer cancel()
			sinkErr := errors.New("view closed")
			result := make(chan error, 1)
			go func() {
				_, err := c.RunTurn(ctx, fixtureTurn(mode, llm.URL), nil, func(ev TurnEvent) error {
					if ev.Kind == "text_delta" {
						return sinkErr
					}
					return nil
				})
				result <- err
			}()
			waitFor(t, started)
			want := sinkErr
			if mode == "error-body" {
				cancel()
				want = context.Canceled
			}
			if err := waitFor(t, result); !errors.Is(err, want) {
				t.Fatalf("got %v, want %v", err, want)
			}
			waitFor(t, released)
		})
	}
}

func TestSlowProviderProbeDoesNotBlockTurnStop(t *testing.T) {
	c := testClient(t)
	ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
	defer cancel()
	turnStarted := make(chan struct{})
	turnStopped := make(chan struct{})
	probeStarted := make(chan struct{})
	releaseProbe := make(chan struct{})
	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		if r.URL.Path == "/probe/chat/completions" {
			close(probeStarted)
			select {
			case <-releaseProbe:
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, `data: {"choices":[{"delta":{"content":"OK"}}]}`+"\n\ndata: [DONE]\n\n")
			case <-ctx.Done():
			}
			return
		}
		close(turnStarted)
		select {
		case <-r.Context().Done():
			close(turnStopped)
		case <-ctx.Done():
		}
	}))
	t.Cleanup(llm.Close)
	turnCtx, stop := context.WithCancel(ctx)
	defer stop()
	turnResult := make(chan error, 1)
	go func() {
		_, err := c.RunTurn(turnCtx, fixtureTurn("blocked", llm.URL), nil, nil)
		turnResult <- err
	}()
	waitFor(t, turnStarted)
	probeResult := make(chan error, 1)
	go func() {
		_, err := c.ProbeProvider(ctx, ProviderConfig{API: "open_ai_chat", Model: "fixture", BaseURL: llm.URL + "/probe"})
		probeResult <- err
	}()
	waitFor(t, probeStarted)
	stop()
	waitFor(t, turnStopped)
	close(releaseProbe)
	if err := waitFor(t, turnResult); !errors.Is(err, context.Canceled) {
		t.Fatal("turn was not cancelled")
	}
	if err := waitFor(t, probeResult); err != nil {
		t.Fatal(err)
	}
}

func TestTaskChangesNeverBlockAnotherRPC(t *testing.T) {
	c := testClient(t)
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	var last TaskRecord
	var revision uint64
	for i := 0; i < 30; i++ {
		var err error
		last, revision, err = c.CreateTask(ctx, "example", "bounded test", "", "request-"+fmt.Sprint(i))
		if err != nil {
			t.Fatal(err)
		}
	}
	// Leave the listener unattended through the burst, including its replies.
	if _, err := c.Hello(ctx); err != nil {
		t.Fatal(err)
	}
	for {
		hint := waitFor(t, c.TaskChanges())
		if hint.Revision == revision {
			if hint.TaskID != last.ID {
				t.Error("last task ID not retained")
			}
			break
		}
	}
	if _, _, err := c.CreateTask(ctx, "example", "bounded test", "", "request-29"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-c.TaskChanges():
		t.Error("idempotent replay emitted a second change")
	case <-time.After(100 * time.Millisecond):
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	if _, ok := <-c.TaskChanges(); ok {
		t.Error("listener did not close")
	}
}

func TestCancelledQueuedWritePreservesOtherTurns(t *testing.T) {
	c := testClient(t)
	if _, err := c.Hello(t.Context()); err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	before := c.conn
	c.mu.Unlock()
	c.writeGate <- struct{}{}
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Millisecond)
	defer cancel()
	_, err := c.Hello(ctx)
	<-c.writeGate
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("queued request: %v", err)
	}
	if _, err := c.Hello(t.Context()); err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn != before || len(c.pending) != 0 {
		t.Fatal("cancelled write affected other RPCs")
	}
}

func TestSteerTurnDefersBrokerToolAndRedirectsModel(t *testing.T) {
	c := testClient(t)
	req1Started := make(chan struct{})
	steeredDone := make(chan struct{})
	var reqCount atomic.Int32
	var sawSteer atomic.Bool
	var brokerRuns atomic.Int32

	llm := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		n := reqCount.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		if n == 1 {
			close(req1Started)
			<-steeredDone
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_defer\",\"function\":{\"name\":\"broker_echo\",\"arguments\":\"{}\"}}]}}]}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			return
		}
		if strings.Contains(string(body), "pivot immediately") && strings.Contains(string(body), "Tool execution skipped") {
			sawSteer.Store(true)
		}
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"pivoted\"}}]}\n\n")
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer llm.Close()

	req := fixtureTurn("run-ws-steer-1", llm.URL)
	req.BrokerTools = []ToolSpec{{
		Name:        "broker_echo",
		Description: "echo",
		Parameters:  ToolSchema{Type: "object"},
	}}

	type turnRes struct {
		text string
		err  error
	}
	done := make(chan turnRes, 1)
	go func() {
		text, err := c.RunTurn(t.Context(), req, func(context.Context, string, json.RawMessage) (string, error) {
			brokerRuns.Add(1)
			return "ran", nil
		}, nil)
		done <- turnRes{text, err}
	}()

	<-req1Started
	ok, err := c.SteerTurn(t.Context(), "run-ws-steer-1", "pivot immediately")
	close(steeredDone)
	if err != nil || !ok {
		t.Fatalf("SteerTurn = (%v, %v), want (true, nil)", ok, err)
	}

	res := <-done
	if res.err != nil || res.text != "pivoted" {
		t.Fatalf("RunTurn = (%q, %v), want (\"pivoted\", nil)", res.text, res.err)
	}
	if brokerRuns.Load() != 0 {
		t.Fatalf("expected deferred broker tool not to execute, got %d runs", brokerRuns.Load())
	}
	if !sawSteer.Load() {
		t.Fatal("second model request did not receive the steering instruction and skipped tool result")
	}
}
