package agent

import (
	"context"
	"testing"
	"testing/synctest"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
)

type scheduledStream struct {
	provider.Adapter
	progress bool
	calls    int
}

func (a *scheduledStream) Stream(ctx context.Context, _ provider.Request, send func(provider.StreamEvent) error) provider.Outcome {
	a.calls++
	for range 3 {
		select {
		case <-ctx.Done():
			return provider.Outcome{Err: apperr.New(apperr.CodeRunCancelled, "run.cancelled")}
		case <-time.After(time.Minute):
			if a.progress {
				if err := send(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: "progress"}); err != nil {
					return provider.Outcome{Err: apperr.New(apperr.CodeRunCancelled, "run.cancelled")}
				}
			}
		}
	}
	return provider.Outcome{StopReason: "stop"}
}

func TestOnlyStalledScheduledStreamsTimeOut(t *testing.T) {
	for _, tc := range []struct {
		name                         string
		scheduled, progress, timeout bool
	}{
		{"silent scheduled call", true, false, true},
		{"progress keeps scheduled stream alive", true, true, false},
		{"ordinary chat keeps its existing deadline", false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				a := &scheduledStream{progress: tc.progress}
				state := &runExecutionState{}
				if tc.scheduled {
					state.scheduled = &scheduledJob{}
				}
				adapter := recordedAdapter{Adapter: a, state: state}
				start := time.Now()
				out := adapter.Stream(t.Context(), provider.Request{}, func(provider.StreamEvent) error { return nil })
				if a.calls != 1 || (tc.timeout && (out.Err == nil || out.Err.Code != apperr.CodeProviderTimeout || time.Since(start) != 2*time.Minute)) || (!tc.timeout && (out.Err != nil || time.Since(start) != 3*time.Minute)) {
					t.Fatalf("elapsed %v, calls %d, error %v", time.Since(start), a.calls, out.Err)
				}
			})
		})
	}
}
