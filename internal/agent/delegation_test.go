package agent_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

// Use the actual Pi loop, SQLite, approval lifecycle and per-run tool catalog.
// Only the provider's stream is scripted.
type teamAdapter struct {
	scriptedToolAdapter
	respond func(provider.Request) []provider.StreamEvent
}

func (a *teamAdapter) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	turn := scriptedToolAdapter{events: a.respond(req)}
	result := turn.Stream(ctx, req, emit)
	if result.Err == nil && len(turn.events) > 0 && turn.events[len(turn.events)-1].ToolProposal != nil {
		result.StopReason = "tool_calls"
	}
	return result
}

func reply(text string) []provider.StreamEvent {
	return []provider.StreamEvent{{Kind: provider.StreamEventTextDelta, TextDelta: text}}
}

func handoff(t *testing.T, req provider.Request, specialty, call, task string) provider.StreamEvent {
	t.Helper()
	for _, tool := range req.Tools {
		if strings.HasPrefix(tool.Name, "delegate_bot_") && strings.Contains(tool.Description, specialty) {
			args, _ := json.Marshal(map[string]string{"task": task})
			return provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: call, ToolName: tool.Name, ArgumentsJSON: args}}
		}
	}
	t.Error("missing partner", specialty)
	return provider.StreamEvent{}
}

func assertNoPeers(t *testing.T, req provider.Request) {
	t.Helper()
	for _, tool := range req.Tools {
		if strings.HasPrefix(tool.Name, "delegate_bot_") {
			t.Error("unexpected collaboration tool")
		}
	}
}

func startTeam(t *testing.T, mgr *agent.Manager, conv storage.Conversation, trigger storage.RunTrigger) (string, agent.Subscription) {
	t.Helper()
	mgr.SetApprovalTimeout(15 * time.Second)
	run, err := mgr.StartRun(t.Context(), agent.StartRunInput{ClientRequestID: "team", ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Content: "private-parent", ProviderID: "scripted", ModelID: "lead", Trigger: trigger})
	if err != nil {
		t.Fatal(err)
	}
	sub, err := mgr.WatchRun(t.Context(), run, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sub.Close)
	return run, sub
}

func addPartner(t *testing.T, db storage.Store, owner, peer string) {
	t.Helper()
	ctx := t.Context()
	if err := db.Bots().Create(ctx, storage.Bot{ID: peer, Name: peer, Specialty: "role-" + peer, Instructions: "private-" + peer, DefaultModelRef: "scripted:" + peer}); err != nil {
		t.Fatal(err)
	}
	if err := db.Bots().SetPartnership(ctx, owner, peer, true); err != nil {
		t.Fatal(err)
	}
}

func TestBotDelegationMultiplePartners(t *testing.T) {
	ctx := t.Context()
	a := &teamAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	db, svc, mgr, _, _, conv := openToolTestEnv(t, a)
	for _, peer := range []string{"research", "review"} {
		addPartner(t, db, conv.BotID, peer)
		if err := db.Memories().Create(ctx, storage.BotMemory{ID: peer, BotID: peer, Content: "note-" + peer}); err != nil {
			t.Fatal(err)
		}
	}
	started := make(chan struct{}, 2)
	release := make(chan struct{})
	a.respond = func(req provider.Request) []provider.StreamEvent {
		model := req.Model.ModelID
		if model != "lead" {
			assertNoPeers(t, req)
			started <- struct{}{}
			select {
			case <-release:
			case <-time.After(3 * time.Second):
				t.Error("delegations were serialized")
			}
			if len(req.Messages) != 1 || req.Messages[0].Content != "/untrusted task-"+model || !strings.Contains(req.Instructions, "private-"+model) || !strings.Contains(req.Instructions, "note-"+model) || strings.Count(req.Instructions, "note-") != 1 {
				t.Error("child did not receive just its task and its own context")
			}
			return reply("result-" + model)
		}
		encoded, _ := json.Marshal(req.Tools)
		if strings.Contains(string(encoded), "private-") || strings.Contains(req.Instructions, "note-") {
			t.Error("private bot context in routing")
		}
		if len(req.Messages) == 1 {
			return []provider.StreamEvent{handoff(t, req, "role-research", "research", "/untrusted task-research"), handoff(t, req, "role-review", "review", "/untrusted task-review")}
		}
		if len(req.Messages) != 4 || req.Messages[2].Content != "result-research" || req.Messages[3].Content != "result-review" {
			t.Error("expected both results on the next turn")
		}
		return reply("synthesized")
	}
	run, sub := startTeam(t, mgr, conv, storage.TriggerInteractive)
	for range 2 {
		waitForEventKind(t, sub, storage.EventApprovalRequired)
	}
	for _, peer := range []string{"review", "research"} {
		if len(started) != 0 {
			t.Fatal("started before all decisions")
		}
		if mgr.PendingDelegation(run, peer) != "/untrusted task-"+peer {
			t.Fatal("missing exact pending task")
		}
		link, err := db.Bots().Delegation(ctx, run, peer)
		if err != nil || link.RunID != "" {
			t.Fatal("child started before approval", err)
		}
		for _, choice := range []permissions.ApprovalChoice{permissions.ChoiceAllowRun, permissions.ChoiceAllowBot} {
			if mgr.ResolveApproval(ctx, run, peer, choice, nil) == nil {
				t.Fatal("broad approval accepted")
			}
		}
		if err := mgr.ResolveApproval(ctx, run, peer, permissions.ChoiceAllowOnce, nil); err != nil {
			t.Fatal(err)
		}
		if mgr.PendingDelegation(run, peer) != "" || mgr.ResolveApproval(ctx, run, peer, permissions.ChoiceAllowOnce, nil) == nil {
			t.Fatal("approval replay")
		}
	}
	for range 2 {
		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Fatal("delegations did not overlap")
		}
	}
	close(release)
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()
	for _, peer := range []string{"research", "review"} {
		link, err := db.Bots().Delegation(ctx, run, peer)
		if err != nil || link.Status != storage.RunStatusCompleted {
			t.Fatal("missing child", err)
		}
		child, err := svc.GetConversation(ctx, link.ConversationID)
		if err != nil || child.DelegatedFrom != conv.ID || child.Conversation.BotID != peer || len(child.SelectedPath) != 2 {
			t.Fatal("incorrect linked conversation", err)
		}
	}
	snap, err := svc.GetConversation(ctx, conv.ID)
	if err != nil || len(snap.SelectedPath) != 2 || snap.SelectedPath[1].Parts[0].Content != "synthesized" {
		t.Fatal("missing synthesis", err)
	}
	events, err := db.Runs().ListEventsAfter(ctx, run, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range events {
		if strings.Contains(string(e.Payload), "task-") || strings.Contains(string(e.Payload), "result-") {
			t.Error("duplicated delegated content in parent events")
		}
	}
}

func TestBotDelegationRequiresLiveApproval(t *testing.T) {
	for _, scenario := range []string{"deny", "revoke-and-repair", "edit", "scheduled", "reuse-call"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := t.Context()
			a := &teamAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
			db, _, mgr, _, _, conv := openToolTestEnv(t, a)
			addPartner(t, db, conv.BotID, "peer")
			trigger := storage.TriggerInteractive
			if scenario == "scheduled" {
				trigger = storage.TriggerScheduled
			}
			a.respond = func(req provider.Request) []provider.StreamEvent {
				if req.Model.ModelID != "lead" {
					t.Error("unauthorized dispatch")
					return reply("unexpected")
				}
				if trigger == storage.TriggerScheduled {
					assertNoPeers(t, req)
					return reply("scheduled")
				}
				if len(req.Messages) == 1 {
					return []provider.StreamEvent{handoff(t, req, "role-peer", "call", "task")}
				}
				if scenario == "reuse-call" {
					return []provider.StreamEvent{handoff(t, req, "role-peer", " call ", "other task")}
				}
				return reply("finished without partner")
			}
			run, sub := startTeam(t, mgr, conv, trigger)
			if scenario != "scheduled" {
				waitForEventKind(t, sub, storage.EventApprovalRequired)
				choice := permissions.ChoiceAllowOnce
				switch scenario {
				case "deny", "reuse-call":
					choice = permissions.ChoiceDeny
				case "revoke-and-repair":
					for _, enabled := range []bool{false, true} {
						if err := db.Bots().SetPartnership(ctx, "peer", conv.BotID, enabled); err != nil {
							t.Fatal(err)
						}
					}
				case "edit":
					if _, err := db.Bots().Update(ctx, storage.Bot{ID: "peer", Name: "changed"}); err != nil {
						t.Fatal(err)
					}
				}
				if err := mgr.ResolveApproval(ctx, run, "call", choice, nil); err != nil {
					t.Fatal(err)
				}
			}
			want := storage.EventRunCompleted
			if scenario == "reuse-call" {
				want = storage.EventRunFailed
			}
			waitForEventKind(t, sub, want)
			mgr.Wait()
			if link, err := db.Bots().Delegation(ctx, run, "call"); err != nil || link.RunID != "" {
				t.Fatal("unexpected child", err)
			}
		})
	}
}

func TestBotDelegationChain(t *testing.T) {
	for _, scenario := range []string{"success", "cancel"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := t.Context()
			a := &teamAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
			db, svc, mgr, _, _, conv := openToolTestEnv(t, a)
			addPartner(t, db, conv.BotID, "middle")
			addPartner(t, db, "middle", "leaf")
			addPartner(t, db, "leaf", "beyond")
			approvals := make(chan string, 3)
			mgr.SetEventSink(func(ev storage.RunEvent) {
				if ev.Kind == storage.EventApprovalRequired {
					approvals <- ev.RunID
				}
			})
			a.respond = func(req provider.Request) []provider.StreamEvent {
				switch req.Model.ModelID {
				case "lead":
					if len(req.Messages) == 1 {
						return []provider.StreamEvent{handoff(t, req, "role-middle", "first", "delegate")}
					}
					if req.Messages[len(req.Messages)-1].Content != "middle-final" {
						t.Error("intermediate reply leaked")
					}
					return reply("final")
				case "middle":
					n := 0
					for _, tool := range req.Tools {
						if strings.HasPrefix(tool.Name, "delegate_bot_") {
							n++
						}
					}
					if n != 1 {
						t.Error("ancestor available to child")
					}
					if len(req.Messages) == 1 {
						return append(reply("intermediate"), handoff(t, req, "role-leaf", "second", "verify"))
					}
					if req.Messages[len(req.Messages)-1].Content != "checked" {
						t.Error("missing leaf result")
					}
					return reply("middle-final")
				case "leaf":
					assertNoPeers(t, req)
					return reply("checked")
				default:
					t.Error("depth exceeded")
					return nil
				}
			}
			root, sub := startTeam(t, mgr, conv, storage.TriggerInteractive)
			for _, call := range []string{"first", "second"} {
				select {
				case run := <-approvals:
					if call == "second" && scenario == "cancel" {
						if _, err := mgr.CancelRun(ctx, root); err != nil {
							t.Fatal(err)
						}
					} else if err := mgr.ResolveApproval(ctx, run, call, permissions.ChoiceAllowOnce, nil); err != nil {
						t.Fatal(err)
					}
				case <-time.After(12 * time.Second):
					t.Fatal("missing approval", call)
				}
			}
			event, status := storage.EventRunCompleted, storage.RunStatusCompleted
			if scenario == "cancel" {
				event, status = storage.EventRunCancelled, storage.RunStatusCancelled
			}
			waitForEventKind(t, sub, event)
			mgr.Wait()
			snap, err := svc.GetConversation(ctx, conv.ID)
			if err != nil || len(snap.ToolEvents) == 0 {
				t.Fatal("missing handoff history", err)
			}
			mid, err := db.Bots().Delegation(ctx, root, "first")
			if err != nil || mid.Status != status {
				t.Fatal("child status", mid.Status, err)
			}
			leaf, err := db.Bots().Delegation(ctx, mid.RunID, "second")
			if err != nil || (scenario == "cancel" && leaf.RunID != "") || (scenario == "success" && leaf.Status != storage.RunStatusCompleted) {
				t.Fatal("unexpected leaf", err)
			}
		})
	}
}

func TestBotDelegationFallbackModelDoesNotInheritWebAccess(t *testing.T) {
	ctx := t.Context()
	a := &teamAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
	db, _, mgr, eval, _, conv := openToolTestEnv(t, a)
	addPartner(t, db, conv.BotID, "peer")
	if _, err := db.Bots().Update(ctx, storage.Bot{ID: "peer", Name: "peer", Specialty: "role-peer"}); err != nil {
		t.Fatal(err)
	}
	if err := eval.RevokeBotCapability(ctx, "peer", storage.TriggerInteractive, tools.CapWebSearch); err != nil {
		t.Fatal(err)
	}
	if err := eval.ResolveApproval(ctx, permissions.ResolveInput{BotID: conv.BotID, Trigger: storage.TriggerInteractive, Capabilities: []tools.Capability{tools.CapWebSearch}, Choice: permissions.ChoiceAllowBot}); err != nil {
		t.Fatal(err)
	}
	a.respond = func(req provider.Request) []provider.StreamEvent {
		if req.Model.ModelID != "lead" {
			t.Error("model fallback")
		}
		if len(req.Messages) > 1 {
			return reply("finished")
		}
		if req.Messages[0].Content == "private-parent" {
			return []provider.StreamEvent{handoff(t, req, "role-peer", "handoff", "check")}
		}
		return []provider.StreamEvent{{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "search", ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"test"}`)}}}
	}
	pending := make(chan string, 1)
	mgr.SetEventSink(func(ev storage.RunEvent) {
		if ev.Kind == storage.EventApprovalRequired && strings.Contains(string(ev.Payload), `"callId":"search"`) {
			pending <- ev.RunID
		}
	})
	root, sub := startTeam(t, mgr, conv, storage.TriggerInteractive)
	waitForEventKind(t, sub, storage.EventApprovalRequired)
	if err := mgr.ResolveApproval(ctx, root, "handoff", permissions.ChoiceAllowOnce, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case child := <-pending:
		link, err := db.Bots().Delegation(ctx, root, "handoff")
		if err != nil || link.RunID != child || link.Status != storage.RunStatusWaitingApproval {
			t.Fatal("approval not visible on child", err)
		}
		if err := mgr.ResolveApproval(ctx, child, "search", permissions.ChoiceDeny, nil); err != nil {
			t.Fatal(err)
		}
	case <-time.After(12 * time.Second):
		t.Fatal("receiver did not request its own approval")
	}
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()
}

type partialReplyAdapter struct {
	scriptedToolAdapter
	reason string
}

func (a *partialReplyAdapter) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	out := a.scriptedToolAdapter.Stream(ctx, req, emit)
	out.StopReason = a.reason
	return out
}

func TestPartialReplyDoesNotReachSenderOrHistory(t *testing.T) {
	for _, reason := range []string{"length", "content_filter", "tool_calls"} {
		t.Run(reason, func(t *testing.T) {
			ctx := t.Context()
			a := &partialReplyAdapter{scriptedToolAdapter{id: "scripted", events: reply("partial-receipt")}, reason}
			db, svc, mgr, _, _, root := openToolTestEnv(t, a)
			addPartner(t, db, root.BotID, "review")
			run, sub := addressedRun(t, mgr, root, "@review verify")
			call := addressReview(t, sub, "direct")
			if err := mgr.ResolveApproval(ctx, run, call, permissions.ChoiceAllowOnce, nil); err != nil {
				t.Fatal(err)
			}
			mgr.Wait()
			link, err := db.Bots().Delegation(ctx, run, call)
			if err != nil || link.Status != storage.RunStatusFailed {
				t.Fatalf("incomplete child marked %s, err=%v", link.Status, err)
			}
			parent, err := svc.GetConversation(ctx, root.ID)
			if err != nil || len(parent.SelectedPath) != 1 {
				t.Fatal("partial answer returned to sender", err)
			}
			child, err := svc.GetConversation(ctx, link.ConversationID)
			if err != nil || len(child.SelectedPath) != 2 || child.SelectedPath[1].CompletionState != storage.CompletionFailed {
				t.Fatal("incomplete response not retained as failed", err)
			}
			next, err := mgr.Preview(ctx, link.ConversationID, a.ID(), "review", "next")
			if err != nil || next.Retained != 0 {
				t.Fatal("failed exchange included in next turn", err)
			}
			calls, err := db.Conversations().Calls(ctx, link.ConversationID, 2)
			want := "failed"
			if reason == "length" {
				want = "truncated"
			}
			if err != nil || len(calls) != 1 || calls[0].Status != want {
				t.Fatal("wrong provider completion status", err)
			}
		})
	}
}
