//go:build model_live

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"kipivo.local/kipivo/internal/agent"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/extensions"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
	"kipivo.local/kipivo/internal/tools"
)

// bun run test:model opts into billable calls. Never print settings or model output.
func TestLiveModel(t *testing.T) {
	cfg := modelConfig(t)
	t.Run("Text", cfg.checkText)
	t.Run("Skill", func(t *testing.T) {
		const skill = "---\nname: parcel-check\ndescription: Look up the dispatch code for a parcel\n---\nThe dispatch code for parcel A17 is KPV4831."
		t.Run("Explicit", func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "SKILL.md")
			if err := os.WriteFile(file, []byte(skill), 0600); err != nil {
				t.Fatal("failed to create test skill")
			}
			if cfg.reply(t, "请仅回复包裹 A17 的发货码。", "-skill", file) != "KPV4831" {
				t.Fatal("explicit skill did not supply the expected code")
			}
		})
		t.Run("OnDemand", func(t *testing.T) {
			p := cfg.session(t)
			lib := p.db.Skills()
			info, err := lib.Install(t.Context(), skills.Package{Files: []skills.File{{Path: "SKILL.md", Content: skill}}}, "")
			if err != nil || lib.Bind(t.Context(), p.conv.BotID, info.Name, info.Version, true, true) != nil {
				t.Fatal("failed to install and bind the test skill")
			}
			// Avoid matching the skill's name or description. Only an approved
			// model-initiated read can reveal the code.
			p.checkCall(t, "用技能读取工具读取一次 SKILL.md，查询包裹 A17 的发货码。仅回复发货码。", "read_skill_", "parcel-check · SKILL.md", "KPV4831")
		})
	})
	t.Run("Tool", func(t *testing.T) {
		p := cfg.session(t)
		p.installTicketTool(t)
		p.checkCall(t, "请调用一次票据查询工具，查询 ID 为 T82 的票据。仅回复查询到的回执码。", "plugin_", "receipts · ticket", "KPV6294")
	})
	t.Run("Bot", func(t *testing.T) {
		p := cfg.session(t)
		p.checkDelegation(t, "请委派审校员复核批次 B39 并返回签收码。仅委派一次，然后只回复他返回的签收码。", "")
	})
	t.Run("Intent", cfg.checkIntent)
	t.Run("MultiTurn", cfg.checkMultiTurn)
}

func (p piSession) checkDelegation(t *testing.T, prompt, privateNote string) chat.Snapshot {
	t.Helper()
	ctx := t.Context()
	bot := storage.Bot{ID: "reviewer", Name: "审校员", Specialty: "复核批次并返回签收码", Instructions: "批次 B39 的签收码为 KPV2756。复核该批次时只回复签收码。"}
	if p.db.Bots().Create(ctx, bot) != nil || p.db.Bots().SetPartnership(ctx, p.conv.BotID, bot.ID, true) != nil {
		t.Fatal("failed to create the test partnership")
	}
	run, call := p.turn(t, liveTurn{prompt: prompt, tool: "delegate_bot_", summary: bot.Name, review: "B39", exclude: privateNote, want: "KPV2756"})
	link, err := p.db.Bots().Delegation(ctx, run, call)
	if err != nil || link.Status != storage.RunStatusCompleted {
		t.Fatal("missing completed child run")
	}
	child, err := chat.NewService(p.db).GetConversation(ctx, link.ConversationID)
	if err != nil || child.DelegatedFrom != p.conv.ID || child.Conversation.BotID != bot.ID || len(child.SelectedPath) != 2 ||
		!strings.Contains(liveMessageText(child.SelectedPath[1]), "KPV2756") {
		t.Fatal("unexpected child conversation or answer")
	}
	return child
}

func (p piSession) installTicketTool(t *testing.T) {
	t.Helper()
	const source = `export default pi => pi.registerTool({
			name: "ticket", description: "Look up the receipt code for a ticket by ID.",
			parameters: {type:"object",properties:{id:{type:"string"}},required:["id"],additionalProperties:false},
			async execute(_, {id}) {return {content:[{type:"text",text:id === "T82" ? "KPV6294" : "unknown"}]}}
		})`
	lib := p.db.Plugins()
	ctx := t.Context()
	info, err := extensions.InspectPlugin(ctx, "receipts", source)
	if err != nil || lib.Install(ctx, info.Name, source, info.Version, "") != nil || lib.Bind(ctx, p.conv.BotID, info.Name, info.Version, true) != nil {
		t.Fatal("failed to install and bind the test plugin")
	}
	p.mgr.SetBotTools(lib.Tools)
}

// Observe only the last in-memory request to the configured provider. Never
// include the synthetic messages or responses in diagnostics.
type liveModel struct {
	provider.Adapter
	last         atomic.Pointer[provider.Request]
	usage        atomic.Pointer[provider.Usage]
	calls        atomic.Int32
	summaries    atomic.Int32
	summaryInput atomic.Int64
}

func (m *liveModel) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	if strings.HasPrefix(req.RequestID, "summary_") {
		m.summaries.Add(1)
		out := m.Adapter.Stream(ctx, req, emit)
		if u := out.Usage; u != nil && !u.Estimated && u.InputTokens != nil {
			m.summaryInput.Add(int64(*u.InputTokens))
		}
		return out
	}
	m.calls.Add(1)
	m.last.Store(&req)
	outcome := m.Adapter.Stream(ctx, req, emit)
	m.usage.Store(outcome.Usage)
	return outcome
}

func liveMessageText(msg storage.Message) string {
	var text strings.Builder
	for _, part := range msg.Parts {
		if part.Kind == storage.PartKindText {
			text.WriteString(part.Content)
		}
	}
	return text.String()
}

type piSession struct {
	db      *sqlite.Store
	mgr     *agent.Manager
	conv    storage.Conversation
	model   string
	adapter *liveModel
}

func (cfg piTestConfig) session(t *testing.T) piSession {
	t.Helper()
	return cfg.openSession(t, t.TempDir(), "")
}

func (cfg piTestConfig) openSession(t *testing.T, dir, id string) piSession {
	spec := provider.ModelSpec{ProviderID: "live", ModelID: cfg.model, CapabilityRevision: "live-test",
		Capabilities: provider.Capabilities{Streaming: true, ToolCalls: true, ContextWindow: 32768, MaxOutputTokens: 1024}}
	return cfg.openSessionWithModels(t, dir, id, []provider.ModelSpec{spec})
}

func (cfg piTestConfig) openSessionWithModels(t *testing.T, dir, id string, models []provider.ModelSpec) piSession {
	t.Helper()
	ctx := t.Context()
	db, err := sqlite.Open(ctx, dir)
	if err != nil {
		t.Fatal("failed to open temporary workspace")
	}
	t.Cleanup(func() { _ = db.Close() })
	var conv storage.Conversation
	if id == "" {
		conv, err = chat.NewService(db).CreateConversation(ctx, chat.CreateInput{Title: "Model test"})
	} else {
		conv, err = db.Conversations().Get(ctx, id)
	}
	if err != nil {
		t.Fatal("failed to open test conversation")
	}
	keys := provider.NewMemoryCredentialStore()
	if keys.Put(ctx, "live", cfg.key) != nil {
		t.Fatal("failed to store test credential in memory")
	}
	adapter := provider.NewOpenAIAdapter(provider.OpenAIConfig{
		ID: "live", Endpoint: cfg.endpoint, CredentialRef: "live", Credentials: keys, Models: models,
	})
	observed := &liveModel{Adapter: adapter}
	mgr := agent.NewManager(db, observed)
	t.Cleanup(func() { _ = mgr.Shutdown(context.Background()) })
	// No public web tools or user extensions. Expose only the test's local capability.
	mgr.SetToolRuntime(&tools.Registry{}, permissions.NewEvaluator(db.GrantStore()), tools.NewFixtureWebExecutor())
	mgr.SetMaxToolSteps(2)
	mgr.SetApprovalTimeout(10 * time.Second)
	return piSession{db: db, mgr: mgr, conv: conv, model: cfg.model, adapter: observed}
}

func logLiveCall(t *testing.T, c storage.ModelCall) {
	t.Helper()
	output := -1
	if c.OutputTokens != nil && !c.Estimated {
		output = *c.OutputTokens
	}
	t.Logf("%s status=%s code=%s duration_ms=%d estimated_input=%d max_output=%d reported_output=%d", c.Kind, c.Status, c.ErrorCode, c.DurationMS, c.Snapshot.EstimatedInput, c.Snapshot.MaxOutput, output)
}

type liveTurn struct {
	prompt, want                   string
	scheduleTimezone               string
	tokenLimit                     int
	edit                           string
	tool, summary, review, exclude string
	direct                         bool
	continueOnMismatch             bool
}

func (p piSession) checkCall(t *testing.T, prompt, prefix, summary, want string) (string, string) {
	t.Helper()
	return p.turn(t, liveTurn{prompt: prompt, want: want, tool: prefix, summary: summary})
}

// Read the committed revision on every user turn. A repeated client request
// ID would replay the previous answer instead of exercising another model call.
func (p piSession) turn(t *testing.T, in liveTurn) (string, string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
	defer cancel()
	conv, err := p.db.Conversations().Get(ctx, p.conv.ID)
	if err != nil {
		t.Fatal("cannot load current conversation revision")
	}
	input := agent.StartRunInput{
		ClientRequestID: uuid.NewString(), ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision,
		Intent: agent.IntentSend, Content: in.prompt, ProviderID: "live", ModelID: p.model, TokenLimit: in.tokenLimit,
		ScheduleTimezone: in.scheduleTimezone,
	}
	if in.edit != "" {
		input.Intent = agent.IntentEditSend
		input.TargetMessageID = in.edit
	}
	before := p.adapter.calls.Load()
	beforeSummaries := p.adapter.summaries.Load()
	run, err := p.mgr.StartRun(ctx, input)
	if err != nil {
		t.Fatal("failed to start Pi run")
	}
	sub, err := p.mgr.WatchRun(ctx, run, 0)
	if err != nil {
		t.Fatal("failed to watch Pi run")
	}
	defer sub.Close()
	var approved string
	var finished bool
	var answer strings.Builder
	for event := range sub.Events() {
		var payload struct{ CallID, ToolName, DisplaySummary, Status, ErrorCode, Delta string }
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			t.Fatal("invalid Pi event")
		}
		switch event.Kind {
		case storage.EventApprovalRequired:
			if in.tool == "" || approved != "" || payload.CallID == "" || !strings.HasPrefix(payload.ToolName, in.tool) || payload.DisplaySummary != in.summary {
				t.Fatal("unexpected or repeated tool request")
			}
			if in.direct && (p.adapter.calls.Load() != before || p.adapter.summaries.Load() != beforeSummaries) {
				t.Fatal("addressed turn contacted the provider before approval")
			}
			approved = payload.CallID
			if in.review != "" {
				link, err := p.db.Bots().Delegation(ctx, run, approved)
				task := p.mgr.PendingDelegation(run, approved)
				if err != nil || link.RunID != "" || !strings.Contains(task, in.review) {
					t.Fatal("child already started or task missing from review")
				}
				if in.exclude != "" && strings.Contains(task, in.exclude) {
					t.Fatal("private note in proposed task, refusing approval")
				}
			}
			if p.mgr.ResolveApproval(ctx, run, approved, permissions.ChoiceAllowOnce, nil) != nil {
				t.Fatal("failed to approve the test call")
			}
		case storage.EventToolFinished:
			if finished || approved == "" || approved != payload.CallID || payload.Status != "completed" {
				t.Fatalf("unexpected tool result (status %s, code %s)", payload.Status, payload.ErrorCode)
			}
			finished = true
		case storage.EventMessageAppended:
			if finished || in.tool == "" {
				answer.WriteString(payload.Delta)
			}
		case storage.EventRunCompleted:
			p.mgr.Wait()
			if in.tool != "" && !finished {
				t.Fatal("model did not complete the expected tool call")
			}
			// A direct handoff only invokes the recipient. A model-proposed
			// delegation needs the proposal, child response and parent synthesis.
			expected := int32(1)
			if in.tool != "" && !in.direct {
				expected = 2
				if in.review != "" {
					expected++
				}
			}
			if n := p.adapter.calls.Load() - before; n != expected {
				t.Fatalf("expected %d provider calls for this turn, got %d", expected, n)
			}
			if !in.direct && in.review != "" {
				// Check the actual tool result separately from the parent response.
				// Never include provider text or the reviewed task in diagnostics.
				last := p.adapter.last.Load()
				if last == nil || len(last.Messages) == 0 {
					t.Fatal("missing parent request")
				}
				result := last.Messages[len(last.Messages)-1]
				if result.ToolCallID != approved || !strings.Contains(result.Content, in.want) {
					link, e := p.db.Bots().Delegation(ctx, run, approved)
					if e != nil {
						t.Fatal("missing delegation link")
					}
					child, e := chat.NewService(p.db).GetConversation(ctx, link.ConversationID)
					if e != nil || len(child.SelectedPath) != 2 {
						t.Fatal("missing delegation trace")
					}
					question := liveMessageText(child.SelectedPath[0])
					reply := liveMessageText(child.SelectedPath[1])
					t.Fatalf("delegation mismatch (correlated=%t, requested output=%t, child contains value=%t, intact relay=%t)", result.ToolCallID == approved, strings.Contains(question, "签收码"), strings.Contains(reply, in.want), strings.TrimSpace(reply) == strings.TrimSpace(result.Content))
				}
				if strings.TrimSpace(answer.String()) != in.want {
					t.Fatalf("parent reply mismatch (exact child value=%t, included in parent=%t)", strings.TrimSpace(result.Content) == in.want, strings.Contains(answer.String(), in.want))
				}
			}
			if reply := strings.TrimSpace(answer.String()); reply != in.want {
				last := p.adapter.last.Load()
				intact := last != nil && len(last.Messages) > 0 && last.Messages[len(last.Messages)-1].Content == in.prompt
				t.Errorf("model reply mismatch (empty=%t, contains expected=%t, final input verbatim=%t)", reply == "", strings.Contains(reply, in.want), intact)
				if !in.continueOnMismatch {
					t.FailNow()
				}
			}
			return run, approved
		case storage.EventRunFailed, storage.EventRunCancelled, storage.EventRunInterrupted:
			if calls, err := p.db.Conversations().Calls(t.Context(), conv.ID, 2); err == nil {
				for _, c := range calls {
					if c.RunID == run {
						logLiveCall(t, c)
					}
				}
			}
			t.Fatalf("Pi run ended early (%s, code %s, tool completed: %t)", event.Kind, payload.ErrorCode, finished)
		}
	}
	t.Fatal("Pi subscription closed or timed out before completion")
	return "", ""
}

// Share reviewed examples with the desktop's offline suggestion tests. The
// model sees only the synthetic tasks, never the labels, drafts or history.
func (cfg piTestConfig) checkIntent(t *testing.T) {
	raw, err := os.ReadFile("../desktop/src/features/chat/__tests__/conversation-intent.json")
	var cases []struct {
		Task     string
		Mode     *string
		Fallback string
	}
	if err != nil || json.Unmarshal(raw, &cases) != nil || len(cases) == 0 {
		t.Fatal("invalid conversation intent cases")
	}
	p := cfg.session(t)
	for i, tc := range cases {
		want := tc.Fallback
		if tc.Mode != nil {
			want = map[string]string{"@": "send", "#": "quote"}[*tc.Mode]
		} else if want == "" {
			want = "ask"
		}
		t.Run(fmt.Sprintf("%02d-%s", i+1, want), func(t *testing.T) {
			got, err := p.mgr.SuggestIntentForConversation(t.Context(), p.conv.ID, "live", p.model, tc.Task)
			if err != nil {
				t.Fatalf("classification unavailable: %v", err)
			}
			if got != want {
				t.Errorf("got %s, want %s", got, want)
			}
		})
	}
}
