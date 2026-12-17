package agent_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// Model an upgrade across a durable plan. The previous fallback had a fixed
// 4096 limit even with no explicit settings. Its pending work stays pinned.
type planOutputModel struct {
	provider.Adapter
	limit int
}

func (a planOutputModel) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	spec, err := a.Adapter.ResolveModel(ctx, id)
	spec.CapabilityRevision = "text-fallback"
	spec.Capabilities.ContextWindow = 32768
	spec.Capabilities.MaxOutputTokens = a.limit
	return spec, err
}

func TestPlanAutomaticOutputAndLegacyResume(t *testing.T) {
	for _, tc := range []struct {
		name                    string
		limit, budget, firstCap int
	}{
		{"automatic", 0, 0, 0},
		{"automatic with shared budget", 0, 18000, 4436}, // three siblings and a recovery share, 64 input each
		{"pre-upgrade fallback", 4096, 0, 4096},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			f := &reviewFixture{before: func(_ context.Context, step string) *apperr.Error {
				if step == "B" {
					return apperr.New(apperr.CodeRateLimited, "fixture.limited")
				}
				return nil
			}}
			a := planOutputModel{f.adapter(t), tc.limit}
			db, svc, m, _, _, c := openToolTestEnv(t, a)
			in := reviewPlan(t, m, c, false)
			in.TokenLimit = tc.budget
			if _, err := m.StartRun(ctx, in); err != nil {
				t.Fatal(err)
			}
			m.Wait()
			calls, err := db.Conversations().Calls(ctx, c.ID, 10)
			if err != nil || len(calls) != 3 {
				t.Fatal("missing independent jobs", len(calls), err)
			}
			for _, call := range calls {
				if call.Snapshot.MaxOutput != tc.firstCap || call.Snapshot.InputCapacity != 28416 {
					t.Fatalf("unexpected stored limit %d / capacity %d", call.Snapshot.MaxOutput, call.Snapshot.InputCapacity)
				}
			}
			f.before = nil
			a.limit = 0
			m.RegisterAdapter(a)
			retry, preview := reviewRequest(t, m, svc, c.ID)
			if preview.NewCalls != 2 || preview.TokenLimit != tc.budget {
				t.Fatal("wrong remaining work or budget")
			}
			got, err := m.ResumeTask(ctx, retry)
			if err != nil {
				t.Fatal(err)
			}
			m.Wait()
			if f.calls() != [4]int32{1, 2, 1, 1} {
				t.Fatal("lost checkpoints", f.calls())
			}
			rows, err := db.Conversations().Calls(ctx, c.ID, 10)
			if err != nil || len(rows) != 5 {
				t.Fatal("missing receipts", len(rows), err)
			}
			remaining := tc.budget - preview.Spent
			for _, call := range rows {
				if call.RunID != got.RunID {
					continue
				}
				want := tc.limit
				if tc.budget > 0 {
					balance := remaining
					if call.Step == 3 {
						balance -= 23 // B settled before the dependent C.
					}
					want = balance/2 - call.Snapshot.EstimatedInput
				}
				if call.Snapshot.MaxOutput != want {
					t.Fatalf("resumed step %d: limit %d, want %d", call.Step, call.Snapshot.MaxOutput, want)
				}
			}
		})
	}
}

func TestAutomaticOutputCanResumeUncertainFinalStep(t *testing.T) {
	ctx := t.Context()
	f := &reviewFixture{before: func(_ context.Context, step string) *apperr.Error {
		if step == "C" {
			return apperr.New(apperr.CodeProviderTimeout, "fixture.timeout")
		}
		return nil
	}}
	_, svc, m, _, _, c := openToolTestEnv(t, planOutputModel{Adapter: f.adapter(t)})
	in := reviewPlan(t, m, c, false)
	in.TokenLimit = 20000
	if _, err := m.StartRun(ctx, in); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	req, preview := reviewRequest(t, m, svc, c.ID)
	const measured = 3 * 23
	want := (in.TokenLimit - measured) / 2
	if preview.NewCalls != 1 || len(preview.UnknownCalls) != 1 || preview.Steps[2].Checkpoint.Reserved != want || preview.Spent != measured+want {
		t.Fatalf("expected one uncertain step with a retained reservation, spent=%d", preview.Spent)
	}
	f.before = nil
	if _, err := m.ResumeTask(ctx, req); err == nil || f.calls() != [4]int32{1, 1, 1, 1} {
		t.Fatal("retried without acknowledgement")
	}
	req.AcknowledgedCallIDs = preview.UnknownCalls
	attempt, err := m.ResumeTask(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	detail, err := m.GetTask(ctx, c.ID, attempt.TaskID, attempt.RunID)
	if err != nil || detail.Status != storage.RunStatusCompleted || detail.Spent != preview.Spent+23 || f.calls() != [4]int32{1, 1, 2, 1} {
		t.Fatal("lost the original reservation or retried a completed step", err)
	}
}

// Exercise the real adapter, Pi and SQLite. A reasoning-only response can
// consume the full output allowance before the first visible text delta.
func TestOutputLimitRecovery(t *testing.T) {
	for _, tc := range []struct {
		name    string
		partial bool
	}{
		{"no visible answer", false},
		{"partial answer", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var req struct {
					Messages  []struct{ Role, Content string }
					MaxTokens json.RawMessage `json:"max_tokens"`
				}
				if json.NewDecoder(r.Body).Decode(&req) != nil || req.MaxTokens != nil {
					t.Error("unexpected model request")
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				var inputs []string
				for _, m := range req.Messages {
					if m.Role == "user" {
						inputs = append(inputs, m.Content)
					}
				}
				w.Header().Set("Content-Type", "text/event-stream")
				n := calls.Add(1)
				switch n {
				case 1:
					fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"hidden-fixture\"}}]}\n\n")
					if tc.partial {
						fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
					}
					fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\n"+
						"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":20,\"completion_tokens\":4096}}\n\n")
				case 2, 3:
					want := "next"
					if n == 3 {
						want = "original"
					}
					if len(inputs) != 1 || inputs[0] != want {
						t.Errorf("call %d carried stale questions or lost its input", n)
					}
					fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\n")
				default:
					t.Error("unexpected model retry")
				}
				fmt.Fprint(w, "data: [DONE]\n\n")
			}))
			defer server.Close()
			keys := provider.NewMemoryCredentialStore()
			if err := keys.Put(ctx, "test", "fixture"); err != nil {
				t.Fatal(err)
			}
			a := provider.NewOpenAIAdapter(provider.OpenAIConfig{ID: "test", Endpoint: server.URL, Credentials: keys, CredentialRef: "test"})
			db, svc, mgr, _, exec, conv := openToolTestEnv(t, a)
			send := func(key, content, retry string) storage.Run {
				t.Helper()
				current, err := db.Conversations().Get(ctx, conv.ID)
				if err != nil {
					t.Fatal(err)
				}
				in := agent.StartRunInput{ClientRequestID: key, ConversationID: conv.ID, ExpectedRevision: current.SelectionRevision, Content: content, ProviderID: a.ID(), ModelID: "text"}
				if retry != "" {
					in.Intent, in.TargetMessageID = agent.IntentRegenerate, retry
				}
				id, err := mgr.StartRun(ctx, in)
				if err != nil {
					t.Fatal(err)
				}
				mgr.Wait()
				run, err := db.Runs().Get(ctx, id)
				if err != nil {
					t.Fatal(err)
				}
				return run
			}
			first := send("first", "original", "")
			if first.Status != storage.RunStatusFailed || first.ErrorCode == nil || *first.ErrorCode != apperr.CodeOutputLimit {
				t.Error("output limit was not distinguished from a service outage")
			}
			records, err := db.Conversations().Calls(ctx, conv.ID, 2)
			if err != nil || len(records) != 1 || records[0].Status != "truncated" || records[0].OutputTokens == nil || *records[0].OutputTokens != 4096 || records[0].ErrorCode != string(apperr.CodeOutputLimit) {
				t.Error("missing truncation or usage in call history", err)
			}
			snap, err := svc.GetConversation(ctx, conv.ID)
			if err != nil {
				t.Fatal(err)
			}
			if limit, ok := snap.OutputLimits[first.ID]; !ok || limit != 0 {
				t.Fatal("service truncation was lost or mislabeled with a local cap")
			}
			if tc.partial {
				if len(snap.SelectedPath) != 2 || snap.SelectedPath[1].CompletionState != storage.CompletionFailed || len(snap.UnattachedTerminalRuns) != 0 {
					t.Fatal("partial text was not retained on its own answer")
				}
			} else if len(snap.SelectedPath) != 1 || len(snap.UnattachedTerminalRuns) != 1 {
				t.Fatal("unexpected empty assistant message")
			}
			data, err := json.Marshal(snap)
			if err != nil || strings.Contains(string(data), "hidden-fixture") {
				t.Fatal("invalid conversation snapshot")
			}
			preview, err := mgr.Preview(ctx, conv.ID, a.ID(), "text", "next")
			if err != nil || preview.Retained != 0 || calls.Load() != 1 {
				t.Error("preview carried a failed turn or made an additional call", err)
			}
			if send("next", "next", "").Status != storage.RunStatusCompleted ||
				send("retry", "", first.InputMessageID).Status != storage.RunStatusCompleted {
				t.Fatal("follow-up or user-directed retry failed")
			}
			preview, err = mgr.Preview(ctx, conv.ID, a.ID(), "text", "after retry")
			if err != nil || preview.Retained != 2 || calls.Load() != 3 || exec.TotalDispatches() != 0 {
				t.Fatal("lost the recovered turn or made an unexpected dispatch", err)
			}
		})
	}
}
