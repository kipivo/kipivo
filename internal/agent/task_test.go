package agent

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

func openTaskTest(t *testing.T) (*sqlite.Store, *Manager, storage.Conversation) {
	t.Helper()
	ctx := t.Context()
	db, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	a := provider.NewFixtureAdapter("work", provider.WithFixtureChunks("OK"))
	m := NewManager(db, a)
	t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
	conv, err := chat.NewService(db).CreateConversation(ctx, chat.CreateInput{Title: "test"})
	if err != nil {
		t.Fatal(err)
	}
	return db, m, conv
}

func taskTurnForTest(t *testing.T, m *Manager, conv storage.Conversation, content, edit string) chat.Snapshot {
	t.Helper()
	in := StartRunInput{ProviderID: "work", ModelID: provider.FixtureModelID, ClientRequestID: content, Content: content, ConversationID: conv.ID, ExpectedRevision: conv.SelectionRevision}
	if edit != "" {
		in.Intent = IntentEditSend
		in.TargetMessageID = edit
	}
	ctx := t.Context()
	if _, err := m.StartRun(ctx, in); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	s, err := chat.NewService(m.store).GetConversation(ctx, conv.ID)
	if err != nil || s.SelectedPath[len(s.SelectedPath)-1].CompletionState != storage.CompletionComplete {
		t.Fatal("missing reply", err)
	}
	return s
}

func TestTaskPlanAndMemoryScopes(t *testing.T) {
	ctx := t.Context()
	db, m, c := openTaskTest(t)
	root, err := m.SaveTaskPlan(ctx, c.ID, c.SelectionRevision, storage.TaskPlan{Goal: "start"})
	if err != nil {
		t.Fatal(err)
	}
	first := taskTurnForTest(t, m, c, "请记住：偏好蓝色。本轮回复 OK。", "")
	rev := first.Conversation.SelectionRevision
	s, err := m.TaskState(ctx, c.ID, rev)
	if err != nil || s.Plan.Goal != "start" || len(s.Candidates) != 1 || s.Candidates[0].Content != "偏好蓝色" {
		t.Fatal("candidate or root plan missing", err)
	}
	if notes, err := db.Memories().ListByBot(ctx, c.BotID); err != nil || len(notes) != 0 {
		t.Fatal("unapproved write", err)
	}
	fake := s.Candidates[0]
	fake.Content = "invented preference"
	if m.ReviewMemory(ctx, c.ID, rev, fake, true) == nil || m.ReviewMemory(ctx, c.ID, rev-1, s.Candidates[0], true) == nil {
		t.Fatal("accepted forged or stale candidate")
	}
	if err = m.ReviewMemory(ctx, c.ID, rev, s.Candidates[0], true); err != nil {
		t.Fatal(err)
	}
	if m.ReviewMemory(ctx, c.ID, rev, s.Candidates[0], true) == nil {
		t.Fatal("decision replay accepted")
	}
	plan := root
	plan.Goal = "private-goal"
	plan.Steps = []storage.PlanStep{{Text: "first", Done: true}, {Text: "next"}}
	saved, err := m.SaveTaskPlan(ctx, c.ID, rev, plan)
	if err != nil || saved.Anchor != first.SelectedPath[1].ID {
		t.Fatal("not anchored to selected branch", err)
	}
	if _, err = m.SaveTaskPlan(ctx, c.ID, rev, plan); err == nil {
		t.Fatal("lost concurrent edit")
	}
	next := taskTurnForTest(t, m, first.Conversation, "next-input", "")
	calls, err := db.Conversations().Calls(ctx, c.ID, 5)
	if err != nil || len(calls) != 2 || calls[0].Snapshot.PlanRevision != saved.Revision || len(calls[0].Snapshot.MemoryIDs) != 1 ||
		len(calls[0].Snapshot.MessageIDs) != 3 || calls[0].MessageID != next.SelectedPath[3].ID {
		t.Fatal("wrong call sources", err)
	}
	raw, _ := json.Marshal(calls)
	for _, s := range []string{"偏好蓝色", "private-goal", "next-input"} {
		if strings.Contains(string(raw), s) {
			t.Fatal("call manifest includes content")
		}
	}
	fork := taskTurnForTest(t, m, next.Conversation, "请记住：偏好灰色", first.SelectedPath[0].ID)
	rev = fork.Conversation.SelectionRevision
	s, err = m.TaskState(ctx, c.ID, rev)
	if err != nil || s.Plan.Goal != "start" || len(s.Candidates) != 1 {
		t.Fatal("sibling inherited unrelated plan", err)
	}
	if err = m.ReviewMemory(ctx, c.ID, rev, s.Candidates[0], false); err != nil {
		t.Fatal(err)
	}
	s, err = m.TaskState(ctx, c.ID, rev)
	if err != nil || len(s.Candidates) != 0 {
		t.Fatal("dismissed note returned", err)
	}
	cleared, err := m.SaveTaskPlan(ctx, c.ID, rev, storage.TaskPlan{Revision: s.Plan.Revision, Anchor: s.Plan.Anchor})
	if err != nil || cleared.Goal != "" {
		t.Fatal(err)
	}
	preview, err := m.Preview(ctx, c.ID, "work", provider.FixtureModelID, "test")
	if err != nil || strings.Contains(preview.Instructions, "start") || !strings.Contains(preview.Instructions, "偏好蓝色") || strings.Contains(preview.Instructions, "偏好灰色") {
		t.Fatal("unexpected plan or memory", err)
	}
	if err = db.Bots().Create(ctx, storage.Bot{ID: "other", Name: "other"}); err != nil {
		t.Fatal(err)
	}
	other, err := chat.NewService(db).CreateConversation(ctx, chat.CreateInput{BotID: "other"})
	if err != nil {
		t.Fatal(err)
	}
	preview, err = m.Preview(ctx, other.ID, "work", provider.FixtureModelID, "test")
	if err != nil || strings.Contains(preview.Instructions, "偏好蓝色") {
		t.Fatal("memory crossed bot boundary", err)
	}
	if err = db.Memories().Delete(ctx, c.BotID, calls[0].Snapshot.MemoryIDs[0]); err != nil {
		t.Fatal(err)
	}
	preview, err = m.Preview(ctx, c.ID, "work", provider.FixtureModelID, "test")
	if err != nil || strings.Contains(preview.Instructions, "偏好蓝色") {
		t.Fatal("deleted memory still used", err)
	}
}

func TestTaskSuggestionsRequireSourceAndApproval(t *testing.T) {
	ctx := t.Context()
	db, m, c := openTaskTest(t)
	s := taskTurnForTest(t, m, c, "文档的固定语言是中文", "")
	s = taskTurnForTest(t, m, s.Conversation, "请记住：密码禁止保存", "")
	rev := s.Conversation.SelectionRevision
	const answer = `{"goal":"prepare","steps":[{"text":"review","done":false}],"memories":[{"turn":1,"quote":"fake"},{"turn":1,"quote":"固定语言是中文"},{"turn":99,"quote":"other"}]}`
	a := provider.NewFixtureAdapter("draft", provider.WithFixtureChunks(answer))
	m.RegisterAdapter(a)
	draft, err := m.SuggestTask(ctx, c.ID, rev, a.ID(), provider.FixtureModelID)
	if err != nil || draft.Plan.Goal != "prepare" || len(draft.Candidates) != 1 || draft.Candidates[0].MessageID != s.SelectedPath[0].ID || strings.Contains(a.LastRequest().Messages[0].Content, "密码") {
		t.Fatal("model suggestion source check failed", err)
	}
	state, err := m.TaskState(ctx, c.ID, rev)
	if err != nil || state.Plan.Goal != "" || len(state.Candidates) != 0 {
		t.Fatal("unreviewed suggestion entered context", err)
	}
	if notes, err := db.Memories().ListByBot(ctx, c.BotID); err != nil || len(notes) != 0 {
		t.Fatal("memory accepted without review")
	}
	m.RegisterAdapter(provider.NewFixtureAdapter("bad", provider.WithFixtureChunks("{")))
	if _, err = m.SuggestTask(ctx, c.ID, rev, "bad", provider.FixtureModelID); err == nil {
		t.Fatal("malformed proposal accepted")
	}
	if _, err = m.SaveTaskPlan(ctx, c.ID, rev, storage.TaskPlan{Goal: "ok", Steps: []storage.PlanStep{{Text: " "}}}); err == nil {
		t.Fatal("invalid plan saved")
	}
}

func TestPlanLineRequiresStoredAncestry(t *testing.T) {
	ctx := t.Context()
	db, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := chat.NewService(db)
	c, err := svc.CreateConversation(ctx, chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	other, err := svc.CreateConversation(ctx, chat.CreateInput{})
	if err != nil {
		t.Fatal(err)
	}
	repo := db.Conversations()
	save := func(id string, p storage.TaskPlan) storage.TaskPlan {
		t.Helper()
		if err := repo.SavePlan(ctx, id, p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	base := save(c.ID, storage.TaskPlan{Goal: "goal", Revision: 1})
	parent := save(c.ID, storage.TaskPlan{Goal: base.Goal, Anchor: "a", Revision: 2, ParentRevision: 1})
	pinned := save(c.ID, storage.TaskPlan{Goal: base.Goal, Anchor: "q", Revision: 1, ParentAnchor: parent.Anchor, ParentRevision: 2})
	save(other.ID, storage.TaskPlan{Goal: base.Goal, Anchor: "foreign", Revision: 3, ParentAnchor: "q", ParentRevision: 1})
	save(c.ID, storage.TaskPlan{Goal: base.Goal, Anchor: "loop", Revision: 3, ParentAnchor: "loop", ParentRevision: 3})
	save(c.ID, storage.TaskPlan{Goal: "different", Anchor: "other-goal", Revision: 3, ParentAnchor: "q", ParentRevision: 1})
	for _, parentKey := range []planKey{{"foreign", 3}, {"loop", 3}, {"missing", 1}, {"a", 2}, {"other-goal", 3}, {"", 0}} {
		attempt := storage.TaskPlan{Goal: base.Goal, Anchor: "edit", Revision: 4, ParentAnchor: parentKey.anchor, ParentRevision: parentKey.revision}
		if verifyPlanLine(ctx, repo, c.ID, attempt, pinned) == nil {
			t.Fatal("accepted unrelated or broken revision", parentKey)
		}
	}
	child := storage.TaskPlan{Goal: base.Goal, Anchor: "child", Revision: 2, ParentAnchor: "q", ParentRevision: 1}
	if err := verifyPlanLine(ctx, repo, c.ID, child, base); err != nil {
		t.Fatal("rejected legitimate cross-anchor chain", err)
	}
}
