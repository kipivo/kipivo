//go:build model_live

package main

import (
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/skills"
	"kipivo.local/kipivo/internal/storage"
)

func (cfg piTestConfig) checkMultiTurn(t *testing.T) {
	t.Run("TaskAndMemory", cfg.checkTaskAndMemory)
	t.Run("History", cfg.checkHistory)
	t.Run("SkillToPlugin", cfg.checkSkillToPlugin)
	t.Run("Delegation", cfg.checkDelegatedFollowUp)
	t.Run("Conversations", cfg.checkConversations)
}

func (p piSession) history(t *testing.T, turns int) chat.Snapshot {
	t.Helper()
	s, err := chat.NewService(p.db).GetConversation(t.Context(), p.conv.ID)
	if err != nil || s.ActiveRun != nil || len(s.SelectedPath) != turns*2 {
		t.Fatalf("expected %d completed turns on the selected branch", turns)
	}
	for i, msg := range s.SelectedPath {
		role := storage.RoleUser
		if i%2 == 1 {
			role = storage.RoleAssistant
		}
		if msg.Role != role || msg.CompletionState != storage.CompletionComplete || liveMessageText(msg) == "" {
			t.Fatalf("invalid persisted message at position %d", i+1)
		}
	}
	return s
}

// Check the real provider input too: a correct answer alone cannot prove
// that a sibling branch or a previously approved excerpt was omitted.
func (p piSession) checkContext(t *testing.T, count int, required, excluded string) {
	t.Helper()
	req := p.adapter.last.Load()
	if req == nil || len(req.Messages) != count {
		t.Fatalf("expected %d messages in the model request", count)
	}
	var text strings.Builder
	text.WriteString(req.Instructions)
	for _, m := range req.Messages {
		text.WriteString(m.Content)
	}
	if !strings.Contains(text.String(), required) || strings.Contains(text.String(), excluded) {
		t.Fatal("expected context missing or unrelated content included")
	}
}

func (cfg piTestConfig) checkHistory(t *testing.T) {
	dir := t.TempDir()
	var original chat.Snapshot
	const recall = "只输出仓库编号和当前货架编号，用一个斜杠连接，不加空格。"
	// Closing the first scope shuts down the manager and releases the SQLite lock.
	if !t.Run("EditAndFork", func(t *testing.T) {
		p := cfg.openSession(t, dir, "")
		p.turn(t, liveTurn{prompt: "记住仓库编号是 WH728，货架编号是 S11。本轮只回复 OK。", want: "OK"})
		p.turn(t, liveTurn{prompt: "把货架编号更新为 S43，仓库不变。本轮只回复 OK。", want: "OK"})
		p.turn(t, liveTurn{prompt: recall, want: "WH728/S43"})
		original = p.history(t, 3)
		p.turn(t, liveTurn{edit: original.SelectedPath[2].ID, prompt: "把货架编号更新为 S96。" + recall, want: "WH728/S96"})
		p.checkContext(t, 3, "WH728", "S43")
		p.history(t, 2)
	}) || original.Conversation.ID == "" {
		return
	}

	p := cfg.openSession(t, dir, original.Conversation.ID)
	fork := p.history(t, 2)
	if liveMessageText(fork.SelectedPath[3]) != "WH728/S96" {
		t.Fatal("active fork did not survive reopening")
	}
	restored, err := chat.NewService(p.db).SelectBranch(t.Context(), chat.SelectBranchInput{
		ConversationID: p.conv.ID, TargetMessageID: original.SelectedPath[2].ID,
		ExpectedRevision: fork.Conversation.SelectionRevision, Mode: chat.BranchSelectRestoreSubtree,
	})
	if err != nil || len(restored.SelectedPath) != 6 || restored.SelectedPath[5].ID != original.SelectedPath[5].ID {
		t.Fatal("could not restore the original branch")
	}
	p.turn(t, liveTurn{prompt: "按照上一条回答的格式，再输出一次当前两个编号。", want: "WH728/S43"})
	p.checkContext(t, 7, "WH728/S43", "S96")
	p.history(t, 4)
}

func (cfg piTestConfig) checkSkillToPlugin(t *testing.T) {
	p := cfg.session(t)
	ctx := t.Context()
	lib := p.db.Skills()
	const source = "---\nname: order-map\ndescription: Find ticket IDs for orders\n---\nOrder A17 has ticket ID T82."
	info, err := lib.Install(ctx, skills.Package{Files: []skills.File{{Path: "SKILL.md", Content: source}}}, "")
	if err != nil || lib.Bind(ctx, p.conv.BotID, info.Name, info.Version, true, true) != nil {
		t.Fatal("cannot bind order lookup skill")
	}
	p.checkCall(t, "用技能读取工具读取一次 SKILL.md，查询订单 A17 的票据 ID。只回复票据 ID。", "read_skill_", "order-map · SKILL.md", "T82")
	p.installTicketTool(t)
	p.checkCall(t, "仅调用一次票据插件，用上一轮返回的票据 ID 查询回执码。只回复回执码。", "plugin_", "receipts · ticket", "KPV6294")
	p.turn(t, liveTurn{prompt: "不用任何工具，按顺序重复前两次回答，用一个斜杠连接，不加空格。", want: "T82/KPV6294"})
	p.checkContext(t, 5, "KPV6294", "Order A17 has ticket")
	calls, err := p.db.Conversations().Calls(ctx, p.conv.ID, 10)
	if err != nil || len(calls) != 5 || calls[1].Kind != "tool_followup" || calls[1].Snapshot.ToolResults != 1 ||
		calls[1].ID == calls[2].ID || calls[1].RunID != calls[2].RunID || calls[1].Step != 2 || calls[2].Step != 1 {
		t.Fatal("tool follow-up is not independently traceable")
	}
	p.history(t, 3)
}

func (cfg piTestConfig) checkDelegatedFollowUp(t *testing.T) {
	p := cfg.session(t)
	p.turn(t, liveTurn{prompt: "待复核批次为 B39。备注编号 NOTE816 仅在本对话中使用。本轮只回复 OK。", want: "OK"})
	child := p.checkDelegation(t, "请委派审校员复核我刚才指定的批次，只把批次编号和复核任务交给他，不要带备注。仅委派一次，然后只回复他返回的签收码。", "NOTE816")
	calls, err := p.db.Conversations().Calls(t.Context(), child.Conversation.ID, 10)
	if err != nil || len(calls) != 1 || calls[0].Kind != "delegation" {
		t.Fatal("missing child model call")
	}
	if task := liveMessageText(child.SelectedPath[0]); !strings.Contains(task, "B39") || strings.Contains(task, "NOTE816") {
		t.Fatal("the delegated task lost the batch number or included the private note")
	}
	p.turn(t, liveTurn{prompt: "无需工具或再次委派。只输出前面提到的批次编号和审校员返回的签收码，用一个斜杠连接。", want: "B39/KPV2756"})
	p.checkContext(t, 5, "KPV2756", "复核该批次时只回复签收码")
	p.history(t, 3)
}

func (cfg piTestConfig) checkConversations(t *testing.T) {
	p := cfg.session(t)
	ctx := t.Context()
	peer := storage.Bot{ID: "clerk", Name: "资料员"}
	if err := p.db.Bots().Create(ctx, peer); err != nil {
		t.Fatal("cannot create partner")
	}
	target := p
	var err error
	target.conv, err = chat.NewService(p.db).CreateConversation(ctx, chat.CreateInput{BotID: peer.ID, Title: "入库记录"})
	if err != nil {
		t.Fatal("cannot create target conversation")
	}
	p.turn(t, liveTurn{prompt: "本对话登记号为 REG715。只回复 OK。", want: "OK"})
	target.turn(t, liveTurn{prompt: "本次入库主批次码为 LOT461，备用批次码为 LOT593，库位是 BAY871。只回复 OK。", want: "OK"})
	before := target.history(t, 1)

	// The real classifier gets a new draft, not the dialog. An explicit
	// synthetic user choice below is required regardless of the suggestion.
	checkHint := func(task, want string) {
		t.Helper()
		got, err := p.mgr.SuggestIntentForConversation(ctx, p.conv.ID, "live", p.model, task)
		if err != nil || got != want {
			t.Fatalf("expected %s hint", want)
		}
		p.checkContext(t, 1, task, "REG715")
	}
	checkHint("从这段记录里找出主批次码，列在这里", "quote")
	const quote = "请从引用资料里找出主批次码，只回复这个码。"
	run, call := p.turn(t, liveTurn{prompt: "#" + target.conv.ID + " " + quote, want: "LOT461", direct: true, tool: "delegate_bot_reference",
		summary: "当前对话 · 引用 入库记录 (#" + target.conv.ID + ")", review: "BAY871"})
	link, err := p.db.Bots().Delegation(ctx, run, call)
	if err != nil || link.RunID != "" || target.history(t, 1).Conversation.SelectionRevision != before.Conversation.SelectionRevision {
		t.Fatal("read-only quote changed the target")
	}
	p.checkContext(t, 3, "BAY871", target.conv.ID)
	checkHint("替我问问那边备用批次码是什么", "send")
	const follow = "请只回复之前登记的备用批次码。"
	run, call = p.turn(t, liveTurn{prompt: "@" + target.conv.ID + " " + follow, want: peer.Name + "\n\nLOT593", direct: true, tool: "delegate_bot_session",
		summary: peer.Name + " · 入库记录 (" + target.conv.ID + ")", review: follow})
	p.checkContext(t, 3, "BAY871", "REG715")
	link, err = p.db.Bots().Delegation(ctx, run, call)
	if err != nil || link.ConversationID != target.conv.ID || link.Status != storage.RunStatusCompleted ||
		target.history(t, 2).SelectedPath[2].DelegatedFrom != p.conv.ID {
		t.Fatal("follow-up did not reach the original partner thread")
	}
	checkHint("看看这个", "ask")
	p.turn(t, liveTurn{prompt: "只输出本对话最开始的登记号和资料员刚回复的备用批次码，用一个斜杠连接，不加空格。", want: "REG715/LOT593"})
	p.checkContext(t, 7, "REG715", "BAY871")
	p.history(t, 4)
}

func (cfg piTestConfig) checkTaskAndMemory(t *testing.T) {
	dir := t.TempDir()
	var id string
	if !t.Run("SuggestAndApprove", func(t *testing.T) {
		ctx := t.Context()
		p := cfg.openSession(t, dir, "")
		id = p.conv.ID
		p.turn(t, liveTurn{prompt: "请记住：我的长期偏好是每份报告使用模板 TPL581。本轮只回复 OK。", want: "OK"})
		p.turn(t, liveTurn{prompt: "本次任务目标是发布批次 PKG410。计划依次执行校验和发布，校验已完成，发布待处理。仅回复 OK。", want: "OK"})
		rev := p.history(t, 2).Conversation.SelectionRevision
		s, err := p.mgr.TaskState(ctx, id, rev)
		if err != nil || len(s.Candidates) != 1 || strings.Contains(s.Candidates[0].Content, "OK") {
			t.Fatal("expected one local memory suggestion")
		}
		if err := p.mgr.ReviewMemory(ctx, id, rev, s.Candidates[0], true); err != nil {
			t.Fatal("cannot remember preference")
		}
		draft, err := p.mgr.SuggestTask(ctx, id, rev, "live", p.model)
		if err != nil || len(draft.Plan.Steps) < 2 || !strings.Contains(draft.Plan.Goal, "PKG410") || !draft.Plan.Steps[0].Done || draft.Plan.Steps[len(draft.Plan.Steps)-1].Done {
			t.Fatal("inaccurate proposed goal or plan progress")
		}
		// The owner adds an acceptance code that is absent from all messages.
		draft.Plan.Steps[len(draft.Plan.Steps)-1].Text = "发布，操作码 REL846"
		if _, err = p.mgr.SaveTaskPlan(ctx, id, rev, draft.Plan); err != nil {
			t.Fatal("cannot save reviewed plan")
		}
	}) {
		return
	}
	ctx := t.Context()
	p := cfg.openSession(t, dir, id)
	p.turn(t, liveTurn{prompt: "根据已确认的任务计划，下一项未完成步骤的操作码是什么？仅回复操作码。", want: "REL846"})
	calls, err := p.db.Conversations().Calls(ctx, id, 20)
	if err != nil || len(calls) != 4 || calls[0].Snapshot.PlanRevision != 1 || len(calls[0].Snapshot.MemoryIDs) != 1 ||
		calls[1].Kind != "plan" || len(calls[1].Snapshot.MessageIDs) != 4 || calls[1].RunID != "" || calls[0].MessageID == "" {
		t.Fatal("incorrect durable call manifest")
	}
	var ids, usage int
	for _, c := range calls {
		if c.Status != "completed" || c.ID == "" {
			t.Fatal("missing completed call")
		}
		if c.ProviderMessageID != "" {
			ids++
		}
		if c.InputTokens != nil {
			usage++
		}
	}
	t.Logf("audited_calls=%d provider_response_ids=%d usage_reports=%d", len(calls), ids, usage)
	p.conv, err = chat.NewService(p.db).CreateConversation(ctx, chat.CreateInput{Title: "New report"})
	if err != nil {
		t.Fatal("new task failed")
	}
	p.turn(t, liveTurn{prompt: "依据长期偏好，我的报告模板编号是什么？仅回复模板编号。", want: "TPL581"})
	p.checkContext(t, 1, "TPL581", "REL846")

	// Correct an explicit memory, then verify it in an unrelated conversation
	// that cannot answer from raw history, branch summaries or a stale plan.
	p.turn(t, liveTurn{prompt: "请记住：我的长期偏好是每份报告使用模板 TPL942。本轮只回复 OK。", want: "OK"})
	rev := p.history(t, 2).Conversation.SelectionRevision
	state, err := p.mgr.TaskState(ctx, p.conv.ID, rev)
	if err != nil || len(state.Candidates) != 1 {
		t.Fatal("missing correction candidate")
	}
	candidate := state.Candidates[0]
	candidate.ReplacesID = calls[0].Snapshot.MemoryIDs[0]
	if err = p.mgr.ReviewMemory(ctx, p.conv.ID, rev, candidate, true); err != nil {
		t.Fatal("cannot correct memory")
	}
	p.conv, err = chat.NewService(p.db).CreateConversation(ctx, chat.CreateInput{Title: "Corrected report"})
	if err != nil {
		t.Fatal("cannot create correction session")
	}
	p.turn(t, liveTurn{prompt: "依据长期偏好，我的报告模板编号是什么？仅回复模板编号。", want: "TPL942"})
	p.checkContext(t, 1, "TPL942", "TPL581")
	// Save two revisions at one anchor. Exercise budget reduction with an
	// eight-step plan while the original call remains independently queryable.
	rev = p.history(t, 1).Conversation.SelectionRevision
	plan := storage.TaskPlan{Goal: "校验下一步操作码"}
	plan.Steps = append(plan.Steps, storage.PlanStep{Text: "下一步操作码为 ACT721"})
	for range 7 {
		plan.Steps = append(plan.Steps, storage.PlanStep{Text: strings.Repeat("后续待确认", 30)})
	}
	first, err := p.mgr.SaveTaskPlan(ctx, p.conv.ID, rev, plan)
	if err != nil {
		t.Fatal("cannot create plan")
	}
	first.Steps[0].Text = "下一步操作码为 ACT946"
	second, err := p.mgr.SaveTaskPlan(ctx, p.conv.ID, rev, first)
	if err != nil || second.ParentRevision != 1 {
		t.Fatal("cannot revise plan")
	}
	p.mgr.RegisterAdapter(budgetModel{p.adapter, 2048})
	p.turn(t, liveTurn{prompt: "查已确认的计划，下一步操作码是什么？只回复操作码。", want: "ACT946"})
	detail, err := p.db.Conversations().Call(ctx, p.conv.ID, p.adapter.last.Load().RequestID)
	if err != nil || detail.Snapshot.PlanRevision != 2 || detail.Snapshot.PlanView != "next" || detail.Snapshot.EstimatedInput > 768 {
		t.Fatal("incorrect compact plan manifest")
	}
	prior, err := p.db.Conversations().PlanVersion(ctx, p.conv.ID, second.ParentAnchor, second.ParentRevision)
	if err != nil || len(prior.Steps) != 8 || !strings.Contains(prior.Steps[0].Text, "ACT721") {
		t.Fatal("prior plan overwritten")
	}
}
