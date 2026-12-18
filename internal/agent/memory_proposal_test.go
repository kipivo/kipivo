package agent

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

type memoryTurn struct {
	text  string
	calls []provider.ToolProposal
	stop  string
}

type memoryAdapter struct {
	*toolOnceAdapter
	turns    []memoryTurn
	requests []provider.Request
}

func (a *memoryAdapter) Stream(_ context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	i := len(a.requests)
	a.requests = append(a.requests, req)
	if i >= len(a.turns) {
		return provider.Outcome{Err: apperr.New(apperr.CodeProviderUnavailable, "unexpected request")}
	}
	turn := a.turns[i]
	if turn.text != "" {
		_ = emit(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: turn.text})
	}
	for _, call := range turn.calls {
		_ = emit(provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: &call})
	}
	return provider.Outcome{StopReason: turn.stop}
}

func runMemoryChat(t *testing.T, input string, composer bool, turns ...memoryTurn) (*Manager, chat.Snapshot, []provider.Request, int) {
	return runMemoryChatWithZone(t, input, composer, "", turns...)
}

func runMemoryChatWithZone(t *testing.T, input string, composer bool, zone string, turns ...memoryTurn) (*Manager, chat.Snapshot, []provider.Request, int) {
	t.Helper()
	ctx := t.Context()
	db, m, c := openTaskTest(t)
	a := &memoryAdapter{toolOnceAdapter: &toolOnceAdapter{FixtureAdapter: provider.NewFixtureAdapter("test")}, turns: turns}
	m.RegisterAdapter(a)
	exec := tools.NewFixtureWebExecutor()
	m.SetToolRuntime(tools.NewDefaultRegistry(nil), permissions.NewEvaluator(db.GrantStore()), exec)
	_, err := m.StartRun(ctx, StartRunInput{ClientRequestID: "new", ConversationID: c.ID, ExpectedRevision: c.SelectionRevision, Content: input, ProviderID: a.ID(), ModelID: provider.FixtureModelID, Composer: composer, ScheduleTimezone: zone})
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	snap, err := chat.NewService(db).GetConversation(ctx, c.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range snap.ToolEvents {
		if strings.Contains(string(e.Payload), memoryTool) {
			t.Fatal("UI proposal in the tool timeline")
		}
	}
	return m, snap, a.requests, int(exec.TotalDispatches())
}

func memoryCall(raw string) provider.ToolProposal {
	return provider.ToolProposal{CallID: "note", ToolName: memoryTool, ArgumentsJSON: []byte(raw)}
}

const preference = "报告用中文"
const noteArgs = `{"quote":"报告用中文"}`

// Exercise the worker without the host's earlier admission and stream guards.
func TestMemoryProposalWorkerRejectsInvalidTurn(t *testing.T) {
	for _, tc := range []struct {
		name, reason string
		offered      bool
	}{
		{"unavailable tool", "tool_calls", false},
		{"unexpected finish reason", "stop", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w, err := piworker.Open(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			defer w.Close()
			defs := []any{}
			if tc.offered {
				defs = append(defs, map[string]any{"name": memoryTool, "description": "test", "parameters": map[string]string{"type": "object"}})
			}
			frame, err := w.Next(map[string]any{
				"type": "run", "limit": 2, "provider": "test", "model": "fixture",
				"window": 1024, "output": 64, "instructions": "", "tools": defs,
				"messages": []any{map[string]string{"role": "user", "content": preference}},
			})
			if err != nil || frame.Type != "model" {
				t.Fatal("missing initial model frame", err)
			}
			call := map[string]any{"type": "toolCall", "id": "note", "name": memoryTool, "arguments": map[string]string{"quote": preference}}
			frame, err = w.Next(map[string]any{"type": "turn", "step": 1, "reason": tc.reason, "text": "正文", "calls": []any{call}})
			if err != piworker.ErrProtocol {
				t.Fatalf("worker accepted invalid proposal: frame=%q error=%v", frame.Type, err)
			}
		})
	}
}

func TestMemoryProposalLoop(t *testing.T) {
	note := memoryCall(noteArgs)
	web := provider.ToolProposal{CallID: "lookup", ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"example"}`)}
	answer := memoryTurn{"完整正文", nil, "stop"}
	withNote := memoryTurn{answer.text, []provider.ToolProposal{note}, "tool_calls"}
	onlyNote := memoryTurn{" \n", []provider.ToolProposal{note}, "tool_calls"}
	search := memoryTurn{"查找中", []provider.ToolProposal{web}, "tool_calls"}
	for _, tc := range []struct {
		name     string
		turns    []memoryTurn
		searches int
	}{
		{"same response", []memoryTurn{withNote}, 0},
		{"needs reply", []memoryTurn{onlyNote, answer}, 0},
		{"after search", []memoryTurn{search, withNote}, 1},
		{"earlier commentary cannot end the turn", []memoryTurn{search, onlyNote, answer}, 1},
		{"mixed calls still execute and continue", []memoryTurn{{"查找中", []provider.ToolProposal{note, web}, "tool_calls"}, answer}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			m, snap, reqs, dispatches := runMemoryChat(t, "请记住：报告用中文。", true, tc.turns...)
			if len(reqs) != len(tc.turns) || dispatches != tc.searches || len(snap.SelectedPath) != 2 || snap.SelectedPath[1].CompletionState != storage.CompletionComplete || !strings.HasSuffix(joinTextParts(snap.SelectedPath[1].Parts), answer.text) {
				t.Fatalf("unexpected reply, model calls=%d tool dispatches=%d", len(reqs), dispatches)
			}
			for i, r := range reqs {
				offered := slices.ContainsFunc(r.Tools, func(d provider.ToolDefinition) bool { return d.Name == memoryTool })
				if offered != (i == 0 || tc.turns[i-1].calls[0].ToolName == "web_search") {
					t.Fatal("incorrect memory tool scope")
				}
				if !offered && !slices.ContainsFunc(r.Messages, func(msg provider.TurnMessage) bool {
					return msg.ToolCallID == note.CallID && strings.Contains(msg.Content, "review_required")
				}) {
					t.Fatal("missing paired acknowledgement")
				}
			}
			c := snap.Conversation
			state, err := m.TaskState(ctx, c.ID, c.SelectionRevision)
			if err != nil || len(state.Candidates) != 1 || state.Candidates[0].ProposalID == "" || state.Candidates[0].Content != preference || state.Candidates[0].MessageID != snap.SelectedPath[0].ID {
				t.Fatal("missing proposal or duplicate local suggestion", err)
			}
			if _, ok := m.PendingSchedule(c.ID, c.SelectionRevision); ok {
				t.Fatal("memory exposed as a schedule")
			}
			if rows, err := m.store.Memories().ListByBot(ctx, c.BotID); err != nil || len(rows) != 0 {
				t.Fatal("saved before confirmation", err)
			}
			candidate := state.Candidates[0]
			forged := candidate
			forged.Content = "中文"
			if m.ReviewMemory(ctx, c.ID, c.SelectionRevision, forged, true) == nil {
				t.Fatal("accepted a changed quote")
			}
			forged = candidate
			forged.ProposalID, forged.ExpiresAtMS = "", 0
			if m.ReviewMemory(ctx, c.ID, c.SelectionRevision, forged, true) == nil {
				t.Fatal("accepted a stripped proposal")
			}
			if err := m.ReviewMemory(ctx, c.ID, c.SelectionRevision, candidate, true); err != nil {
				t.Fatal(err)
			}
			if m.ReviewMemory(ctx, c.ID, c.SelectionRevision, candidate, true) == nil {
				t.Fatal("accepted twice")
			}
			rows, err := m.store.Memories().ListByBot(ctx, c.BotID)
			if err != nil || len(rows) != 1 || rows[0].Content != preference || rows[0].SourceMessageID != candidate.MessageID {
				t.Fatal("missing confirmed memory", err)
			}
		})
	}
}

func TestMemoryProposalSourcesAndScope(t *testing.T) {
	for _, tc := range []struct {
		name, input, raw string
		composer         bool
		stop             string
	}{
		{"not in user text", "another", noteArgs, true, "tool_calls"},
		{"sensitive source", preference + " 密码", noteArgs, true, "tool_calls"},
		{"extra key", preference, `{"quote":"报告用中文","botId":"other"}`, true, "tool_calls"},
		{"duplicate key", preference, `{"quote":"other","quote":"报告用中文"}`, true, "tool_calls"},
		{"no composer scope", preference, noteArgs, false, "tool_calls"},
		{"incomplete", preference, noteArgs, true, "stop"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, snap, reqs, dispatches := runMemoryChat(t, tc.input, tc.composer, memoryTurn{preference, []provider.ToolProposal{memoryCall(tc.raw)}, tc.stop})
			if len(reqs) != 1 || dispatches != 0 {
				t.Fatal("unexpected follow-up or execution")
			}
			if !tc.composer && slices.ContainsFunc(reqs[0].Tools, func(d provider.ToolDefinition) bool { return d.Name == memoryTool }) {
				t.Fatal("memory offered outside composer")
			}
			s, err := m.TaskState(t.Context(), snap.Conversation.ID, snap.Conversation.SelectionRevision)
			if err != nil || len(s.Candidates) != 0 {
				t.Fatal("invalid proposal became actionable", err)
			}
		})
	}
}

func TestMemoryProposalLifetime(t *testing.T) {
	for _, name := range []string{"dismiss", "expire", "switch branch"} {
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			m, snap, _, _ := runMemoryChat(t, preference, true, memoryTurn{"正文", []provider.ToolProposal{memoryCall(noteArgs)}, "tool_calls"})
			id, rev := snap.Conversation.ID, snap.Conversation.SelectionRevision
			s, err := m.TaskState(ctx, id, rev)
			if err != nil || len(s.Candidates) != 1 {
				t.Fatal("missing proposal", err)
			}
			c := s.Candidates[0]
			switch name {
			case "dismiss":
				if err := m.ReviewMemory(ctx, id, rev, c, false); err != nil {
					t.Fatal(err)
				}
			case "expire":
				m.SetClock(func() time.Time { return time.UnixMilli(c.ExpiresAtMS).Add(time.Millisecond) })
			case "switch branch":
				for _, msg := range snap.SelectedPath {
					next, err := chat.NewService(m.store).SelectBranch(ctx, chat.SelectBranchInput{ConversationID: id, TargetMessageID: msg.ID, ExpectedRevision: rev, Mode: chat.BranchSelectExactEndpoint})
					if err != nil {
						t.Fatal(err)
					}
					rev = next.Conversation.SelectionRevision
				}
			}
			if m.ReviewMemory(ctx, id, rev, c, true) == nil {
				t.Fatal("stale proposal accepted")
			}
			if s, err := m.TaskState(ctx, id, rev); err != nil || len(s.Candidates) != 0 {
				t.Fatal("stale proposal still visible", err)
			}
		})
	}
}

func TestMemoryProposalRequiresCompletedAnswer(t *testing.T) {
	note := memoryCall(noteArgs)
	second := note
	second.CallID = "another"
	noAnswer := memoryTurn{"", []provider.ToolProposal{note}, "tool_calls"}
	for _, tc := range []struct {
		name       string
		status     storage.CompletionState
		turns      []memoryTurn
		candidates int
	}{
		{"multiple suggestions", storage.CompletionComplete, []memoryTurn{{"正文", []provider.ToolProposal{note, second}, "tool_calls"}}, 1},
		{"repeated suggestion", storage.CompletionComplete, []memoryTurn{noAnswer, {"正文", []provider.ToolProposal{second}, "tool_calls"}}, 1},
		{"truncated final answer", storage.CompletionFailed, []memoryTurn{noAnswer, {"partial", nil, "length"}}, 0},
		{"empty final answer", storage.CompletionFailed, []memoryTurn{noAnswer, {" ", nil, "stop"}}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, snap, requests, dispatches := runMemoryChat(t, preference, true, tc.turns...)
			if len(requests) != len(tc.turns) || dispatches != 0 || len(snap.SelectedPath) != 2 || snap.SelectedPath[1].CompletionState != tc.status {
				t.Fatalf("unexpected completion state %s", snap.SelectedPath[1].CompletionState)
			}
			s, err := m.TaskState(t.Context(), snap.Conversation.ID, snap.Conversation.SelectionRevision)
			if err != nil || len(s.Candidates) != tc.candidates {
				t.Fatalf("unexpected candidate count %d: %v", len(s.Candidates), err)
			}
		})
	}
}
