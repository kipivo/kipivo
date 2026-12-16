package agent_test

import (
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func addressedRun(t *testing.T, mgr *agent.Manager, conv storage.Conversation, content string) (string, agent.Subscription) {
	t.Helper()
	mgr.SetApprovalTimeout(15 * time.Second)
	run, err := mgr.StartRun(t.Context(), agent.StartRunInput{ClientRequestID: conv.ID, ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Content: content, ProviderID: "scripted", ModelID: "lead"})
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

func addressReview(t *testing.T, sub agent.Subscription, kind string) string {
	t.Helper()
	event := waitForEventKind(t, sub, storage.EventApprovalRequired)
	var approval struct{ CallID, ToolName string }
	if err := json.Unmarshal(event.Payload, &approval); err != nil || approval.CallID == "" || approval.ToolName != "delegate_bot_"+kind {
		t.Fatal("wrong addressed approval", err)
	}
	return approval.CallID
}

func seedThread(t *testing.T, db storage.Store, svc chat.Service, bot, body string) storage.Conversation {
	t.Helper()
	ctx := t.Context()
	c, err := svc.CreateConversation(ctx, chat.CreateInput{BotID: bot, Title: "Notes"})
	if err != nil {
		t.Fatal(err)
	}
	id := "question-" + c.ID
	if err := db.Messages().Create(ctx, storage.Message{ID: id, ConversationID: c.ID, Role: storage.RoleUser, Position: 1, CompletionState: storage.CompletionComplete, Parts: []storage.MessagePart{{Kind: storage.PartKindText, Content: body}}, CreatedAt: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Conversations().UpdateSelection(ctx, c.ID, &id, c.SelectionRevision); err != nil {
		t.Fatal(err)
	}
	c, err = db.Conversations().Get(ctx, c.ID)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestAddressRoutesAndReadOnlyReferences(t *testing.T) {
	for _, mode := range []string{"direct", "session", "bare", "reference"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			var calls atomic.Int32
			a := &teamAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
			db, svc, mgr, _, _, root := openToolTestEnv(t, a)
			if err := db.Bots().Create(ctx, storage.Bot{ID: "bot_peer", Name: "资料员", DefaultModelRef: "scripted:research"}); err != nil {
				t.Fatal(err)
			}
			target := seedThread(t, db, svc, "bot_peer", "target-history")
			ref := seedThread(t, db, svc, root.BotID, "source-text")
			if err := db.Conversations().SaveDraft(ctx, target.ID, "verify"); err != nil {
				t.Fatal(err)
			}
			if err := db.Conversations().SaveDraft(ctx, ref.ID, "private-draft"); err != nil {
				t.Fatal(err)
			}
			if err := db.Memories().Create(ctx, storage.BotMemory{ID: "memory", BotID: root.BotID, Content: "source-note"}); err != nil {
				t.Fatal(err)
			}
			var delivered string
			session := mode == "session" || mode == "bare"
			a.respond = func(req provider.Request) []provider.StreamEvent {
				calls.Add(1)
				last := req.Messages[len(req.Messages)-1].Content
				delivered = last
				if !strings.Contains(last, "source-text") || !strings.HasSuffix(last, "verify") || strings.Contains(last, "private-draft") {
					t.Error("wrong reference content")
				}
				if mode == "reference" {
					if req.Model.ModelID != "lead" {
						t.Error("reference rerouted")
					}
				} else if req.Model.ModelID != "research" || strings.Contains(req.Instructions, "source-note") {
					t.Error("wrong recipient or inherited private memory")
				}
				if session {
					if len(req.Messages) != 2 || req.Messages[0].Content != "target-history" {
						t.Error("missing session context")
					}
				} else if len(req.Messages) != 1 {
					t.Error("unexpected prior messages")
				}
				return reply("report")
			}
			prefix := map[string]string{"direct": "@资料员 ", "session": "@" + target.ID + " ", "bare": target.ID + " ", "reference": ""}[mode]
			run, sub := addressedRun(t, mgr, root, prefix+"#"+ref.ID+" verify")
			kind := mode
			if session {
				kind = "session"
			}
			call := addressReview(t, sub, kind)
			review := mgr.PendingDelegation(run, call)
			if calls.Load() != 0 || !strings.Contains(review, "source-text") || !strings.HasSuffix(review, "verify") || strings.Contains(review, "private-draft") {
				t.Fatal("unreviewed content")
			}
			if err := mgr.ResolveApproval(ctx, run, call, permissions.ChoiceAllowOnce, nil); err != nil {
				t.Fatal(err)
			}
			waitForEventKind(t, sub, storage.EventRunCompleted)
			mgr.Wait()
			if delivered != review {
				t.Fatal("provider input differs from the approved projection")
			}
			if calls.Load() != 1 {
				t.Fatal("extra model call")
			}
			source, err := svc.GetConversation(ctx, ref.ID)
			if err != nil || len(source.SelectedPath) != 1 || source.Conversation.SelectionRevision != ref.SelectionRevision {
				t.Fatal("reference was modified", err)
			}
			if draft, err := db.Conversations().Draft(ctx, target.ID); err != nil || draft != "verify" {
				t.Fatal("recipient draft lost", err)
			}
			link, err := db.Bots().Delegation(ctx, run, call)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "reference" && link.RunID != "" {
				t.Fatal("reference created a subtask")
			}
			if mode == "direct" && (link.ConversationID == "" || link.ConversationID == target.ID) {
				t.Fatal("mention reused an unrelated session")
			}
			if session {
				snap, err := svc.GetConversation(ctx, target.ID)
				if err != nil || link.ConversationID != target.ID || len(snap.SelectedPath) != 3 || snap.DelegatedFrom != "" || snap.SelectedPath[0].DelegatedFrom != "" || snap.SelectedPath[1].DelegatedFrom != root.ID || snap.SelectedPath[1].Parts[0].Content != "verify" {
					t.Fatal("wrong session linkage", err)
				}
			}
			snap, err := svc.GetConversation(ctx, root.ID)
			if err != nil || len(snap.SelectedPath) != 2 || !strings.Contains(snap.SelectedPath[1].Parts[0].Content, "report") {
				t.Fatal("no returned reply", err)
			}
			for _, ev := range snap.ToolEvents {
				if strings.Contains(string(ev.Payload), "source-text") {
					t.Error("quote duplicated into tool metadata")
				}
			}
			if peers, err := db.Bots().Partners(ctx, root.BotID); err != nil || len(peers) != 0 {
				t.Fatal("direct send enabled permanent pairing")
			}
		})
	}
}

func TestAddressRequiresApprovalAndStableDestination(t *testing.T) {
	for _, mode := range []string{"deny", "target", "reference", "bot"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			a := &teamAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}, respond: func(provider.Request) []provider.StreamEvent {
				t.Error("unexpected inference")
				return reply("unexpected")
			}}
			db, svc, mgr, _, _, root := openToolTestEnv(t, a)
			if err := db.Bots().Create(ctx, storage.Bot{ID: "peer", Name: "Peer"}); err != nil {
				t.Fatal(err)
			}
			target := seedThread(t, db, svc, "peer", "original")
			ref := seedThread(t, db, svc, root.BotID, "reference")
			run, sub := addressedRun(t, mgr, root, "@"+target.ID+" #"+ref.ID+" check")
			call := addressReview(t, sub, "session")
			choice := permissions.ChoiceAllowOnce
			want := storage.EventRunFailed
			switch mode {
			case "deny":
				choice = permissions.ChoiceDeny
				want = storage.EventRunCancelled
			case "target":
				if _, err := db.Conversations().UpdateSelection(ctx, target.ID, target.ActiveLeafMessageID, target.SelectionRevision); err != nil {
					t.Fatal(err)
				}
			case "reference":
				if err := svc.DeleteConversation(ctx, ref.ID); err != nil {
					t.Fatal(err)
				}
			case "bot":
				if _, err := db.Bots().Update(ctx, storage.Bot{ID: "peer", Name: "changed"}); err != nil {
					t.Fatal(err)
				}
			}
			if err := mgr.ResolveApproval(ctx, run, call, choice, nil); err != nil {
				t.Fatal(err)
			}
			waitForEventKind(t, sub, want)
			mgr.Wait()
			if link, err := db.Bots().Delegation(ctx, run, call); err != nil || link.RunID != "" {
				t.Fatal("stale dispatch", err)
			}
			if snap, err := svc.GetConversation(ctx, target.ID); err != nil || len(snap.SelectedPath) != 1 {
				t.Fatal("unexpected message", err)
			}
		})
	}
}

func TestAddressRejectsAmbiguousOrMissingRecipientsBeforeCommit(t *testing.T) {
	ctx := t.Context()
	a := &teamAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}, respond: func(req provider.Request) []provider.StreamEvent { return reply("ok") }}
	db, svc, mgr, _, _, root := openToolTestEnv(t, a)
	for _, id := range []string{"one", "two"} {
		if err := db.Bots().Create(ctx, storage.Bot{ID: id, Name: "Same"}); err != nil {
			t.Fatal(err)
		}
	}
	for _, content := range []string{"@Same test", "@one @one test", "@missing test", "#conv_missing check", "@" + root.ID + " hello", "@one", "@one " + strings.Repeat("字", 4001)} {
		if _, err := mgr.StartRun(ctx, agent.StartRunInput{ClientRequestID: "invalid", ConversationID: root.ID, ExpectedRevision: root.SelectionRevision, Content: content, ProviderID: "scripted", ModelID: "lead"}); err == nil {
			t.Fatal("accepted invalid address")
		}
	}
	snap, err := svc.GetConversation(ctx, root.ID)
	if err != nil || len(snap.SelectedPath) != 0 {
		t.Fatal("invalid address changed history")
	}
	_, sub := addressedRun(t, mgr, root, "mail alice@example.test and literal @Same #conv_example")
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()
}

func TestAddressMultipleRecipientsNeedIndependentApproval(t *testing.T) {
	ctx := t.Context()
	var calls atomic.Int32
	a := &teamAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}, respond: func(req provider.Request) []provider.StreamEvent {
		if req.Model.ModelID != "second" || len(req.Messages) != 1 || req.Messages[0].Content != "review" {
			t.Error("sent to an unexpected destination")
		}
		calls.Add(1)
		return reply("checked")
	}}
	db, _, mgr, _, _, root := openToolTestEnv(t, a)
	for _, id := range []string{"first", "second"} {
		if err := db.Bots().Create(ctx, storage.Bot{ID: "bot_" + id, Name: "Reviewer", DefaultModelRef: "scripted:" + id}); err != nil {
			t.Fatal(err)
		}
	}
	run, sub := addressedRun(t, mgr, root, "@bot_first @bot_second review")
	first := addressReview(t, sub, "direct")
	if err := mgr.ResolveApproval(ctx, run, first, permissions.ChoiceDeny, nil); err != nil {
		t.Fatal(err)
	}
	second := addressReview(t, sub, "direct")
	if calls.Load() != 0 || first == second || mgr.ResolveApproval(ctx, run, first, permissions.ChoiceAllowOnce, nil) == nil {
		t.Fatal("approval reused")
	}
	if err := mgr.ResolveApproval(ctx, run, second, permissions.ChoiceAllowOnce, nil); err != nil {
		t.Fatal(err)
	}
	waitForEventKind(t, sub, storage.EventRunCompleted)
	mgr.Wait()
	if calls.Load() != 1 {
		t.Fatal("delivery count")
	}
}
