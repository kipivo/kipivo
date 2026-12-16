package agent_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

func TestSkillRevokedAfterAdmission(t *testing.T) {
	for _, mode := range []string{"manual", "prompt", "automatic", "on-demand", "before-followup"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			a := &teamAdapter{scriptedToolAdapter: scriptedToolAdapter{id: "scripted"}}
			db, _, mgr, _, exec, conv := openToolTestEnv(t, a)
			lib := db.Skills()
			file := skills.File{Path: "SKILL.md", Content: "---\nname: report\ndescription: review notes\ntriggers: [weekly]\n---\nprivate-fixture"}
			input := "/report prepare"
			auto := mode == "automatic" || mode == "on-demand"
			switch mode {
			case "prompt":
				file = skills.File{Path: "prompts/report.md", Content: "private-fixture $1"}
			case "automatic":
				input = "weekly"
			case "on-demand":
				input = "help"
			}
			info, err := lib.Install(ctx, skills.Package{Files: []skills.File{file}}, "")
			if err != nil {
				t.Fatal(err)
			}
			if err = lib.Bind(ctx, conv.BotID, info.Name, info.Version, true, auto); err != nil {
				t.Fatal(err)
			}
			preview, err := mgr.Preview(ctx, conv.ID, a.ID(), "m1", input)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "on-demand" && strings.Contains(preview.Instructions, "private-fixture") {
				t.Fatal("preview read an unapproved skill")
			}
			calls := 0
			a.respond = func(req provider.Request) []provider.StreamEvent {
				calls++
				if calls == 1 {
					if req.Instructions != preview.Instructions {
						t.Error("preview drift")
					}
					if mode == "prompt" && req.Messages[len(req.Messages)-1].Content != preview.ExpandedPrompt {
						t.Error("prompt drift")
					}
					if mode == "on-demand" {
						for _, def := range req.Tools {
							if strings.HasPrefix(def.Name, "read_skill_") {
								return []provider.StreamEvent{{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "read", ToolName: def.Name, ArgumentsJSON: []byte(`{"path":"SKILL.md"}`)}}}
							}
						}
						t.Error("missing reader")
					} else if !strings.Contains(req.Instructions+req.Messages[len(req.Messages)-1].Content, "private-fixture") {
						t.Error("missing selected skill")
					}
				}
				if mode == "on-demand" && calls == 2 && !strings.Contains(req.Messages[len(req.Messages)-1].Content, "private-fixture") {
					t.Error("approved source not delivered")
				}
				return []provider.StreamEvent{{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{CallID: "search", ToolName: "web_search", ArgumentsJSON: []byte(`{"query":"public"}`)}}}
			}
			id, err := mgr.StartRun(ctx, agent.StartRunInput{ClientRequestID: "revoke", ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Content: input, ProviderID: a.ID(), ModelID: "m1"})
			if err != nil {
				t.Fatal(err)
			}
			sub, err := mgr.WatchRun(ctx, id, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer sub.Close()
			waitForEventKind(t, sub, storage.EventApprovalRequired)
			want := 1
			if mode == "on-demand" {
				want = 2
				if err = mgr.ResolveApproval(ctx, id, "read", permissions.ChoiceAllowOnce, nil); err != nil {
					t.Fatal(err)
				}
				waitForEventKind(t, sub, storage.EventApprovalRequired)
			}
			rebind := func() error {
				if err := lib.Bind(ctx, conv.BotID, info.Name, info.Version, false, false); err != nil {
					return err
				}
				return lib.Bind(ctx, conv.BotID, info.Name, info.Version, true, auto)
			}
			var expectedDispatches int64
			if mode == "before-followup" {
				expectedDispatches = 1
				exec.SetOnExecute(func(context.Context, tools.ValidatedCall) error { return rebind() })
			} else if err := rebind(); err != nil {
				t.Fatal(err)
			}
			if err = mgr.ResolveApproval(ctx, id, "search", permissions.ChoiceAllowOnce, nil); err != nil {
				t.Fatal(err)
			}
			waitForEventKind(t, sub, storage.EventRunFailed)
			mgr.Wait()
			if calls != want || exec.TotalDispatches() != expectedDispatches {
				t.Fatal("stale authorization used")
			}
			records, err := db.Conversations().Calls(ctx, conv.ID, 8)
			if err != nil || len(records) != want {
				t.Fatal("invalid call history", err)
			}
			data, _ := json.Marshal(records)
			if strings.Contains(string(data), "private-fixture") || strings.Contains(strings.ToLower(string(data)), "skillactivation") {
				t.Fatal("runtime grant escaped into call metadata")
			}
		})
	}
}

type truncatedProposal struct{ scriptedToolAdapter }

func (a *truncatedProposal) Stream(ctx context.Context, r provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	_ = emit(provider.StreamEvent{Kind: provider.StreamEventToolProposal, ToolProposal: &provider.ToolProposal{ToolName: "web_search", CallID: "partial", ArgumentsJSON: []byte(`{"query":"public"}`)}})
	return provider.Outcome{StopReason: "length"}
}

func TestTruncatedProposalDoesNotDispatch(t *testing.T) {
	ctx := t.Context()
	a := &truncatedProposal{scriptedToolAdapter{id: "scripted"}}
	db, _, mgr, _, exec, conv := openToolTestEnv(t, a)
	id, err := mgr.StartRun(ctx, agent.StartRunInput{ClientRequestID: "partial", ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Content: "search", ProviderID: a.ID(), ModelID: "m1", WebScope: "web"})
	if err != nil {
		t.Fatal(err)
	}
	mgr.Wait()
	run, err := db.Runs().Get(ctx, id)
	if err != nil || run.Status != storage.RunStatusFailed || exec.TotalDispatches() != 0 {
		t.Fatal("partial call was dispatched", err)
	}
}

func TestAmbiguousSkillDoesNotCommitInput(t *testing.T) {
	ctx := t.Context()
	a := &piRecordingAdapter{scriptedToolAdapter: &scriptedToolAdapter{id: "scripted"}}
	db, svc, mgr, _, _, conv := openToolTestEnv(t, a)
	for _, name := range []string{"first", "second"} {
		info, err := db.Skills().Install(ctx, skills.Package{Files: []skills.File{{Path: "SKILL.md", Content: "---\nname: " + name + "\ndescription: shared cue\n---\nprivate-fixture"}}}, "")
		if err != nil {
			t.Fatal(err)
		}
		if err = db.Skills().Bind(ctx, conv.BotID, info.Name, info.Version, true, true); err != nil {
			t.Fatal(err)
		}
	}
	input := agent.StartRunInput{ClientRequestID: "ambiguous", ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision, Content: "shared cue", ProviderID: a.ID(), ModelID: "m1"}
	if _, err := mgr.StartRun(ctx, input); err == nil {
		t.Fatal("ambiguous request accepted")
	}
	snap, err := svc.GetConversation(ctx, conv.ID)
	if err != nil || len(snap.SelectedPath) != 0 || snap.Conversation.SelectionRevision != conv.SelectionRevision {
		t.Fatal("failed policy left a message or advanced the revision", err)
	}
	if _, err = mgr.Preview(ctx, conv.ID, a.ID(), "m1", "@bot shared cue"); err != nil {
		t.Fatal("addressed preview invoked a skill", err)
	}
	input.Content = "/first shared cue"
	id, err := mgr.StartRun(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	mgr.Wait()
	if again, err := mgr.StartRun(ctx, input); err != nil || again != id || len(a.requests) != 1 {
		t.Fatal("idempotent admission changed", err)
	}
}
