package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/storage/sqlite"
)

type summaryAdapter struct {
	*provider.FixtureAdapter
	started   chan struct{}
	result    provider.Outcome
	notes     string
	propose   bool
	automatic bool
	summaries []provider.Request
}

func newSummaryAdapter() *summaryAdapter {
	return &summaryAdapter{
		FixtureAdapter: provider.NewFixtureAdapter("synthetic", provider.WithFixtureChunks("answer")),
		notes:          "early-fact", result: provider.Outcome{StopReason: "stop"},
	}
}

func (a *summaryAdapter) ResolveModel(ctx context.Context, id string) (provider.ModelSpec, error) {
	model, err := a.FixtureAdapter.ResolveModel(ctx, id)
	model.Capabilities.ContextWindow = 2400
	model.Capabilities.MaxOutputTokens = 512
	if a.automatic {
		model.Capabilities.MaxOutputTokens = 0
	}
	return model, err
}

func (a *summaryAdapter) Stream(ctx context.Context, req provider.Request, emit func(provider.StreamEvent) error) provider.Outcome {
	if !strings.HasPrefix(req.RequestID, "summary_") {
		return a.FixtureAdapter.Stream(ctx, req, emit)
	}
	a.summaries = append(a.summaries, req)
	if a.started != nil {
		close(a.started)
		<-ctx.Done()
	}
	_ = emit(provider.StreamEvent{Kind: provider.StreamEventTextDelta, TextDelta: a.notes})
	if a.propose {
		_ = emit(provider.StreamEvent{Kind: provider.StreamEventToolProposal})
	}
	return a.result
}

func summaryEnvironment(t *testing.T, a *summaryAdapter) (*sqlite.Store, *Manager, StartRunInput) {
	t.Helper()
	ctx := t.Context()
	db, err := sqlite.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	mgr := NewManager(db, a)
	t.Cleanup(func() { _ = mgr.Shutdown(context.Background()) })
	const id = "conv_long"
	if err := db.Conversations().Create(ctx, storage.Conversation{ID: id}); err != nil {
		t.Fatal(err)
	}
	var parent *string
	for i := 0; i < 15; i++ {
		q := msg(fmt.Sprintf("q%d", i), storage.RoleUser, fmt.Sprintf("record-%02d ", i)+strings.Repeat("x", 600))
		r := msg(fmt.Sprintf("a%d", i), storage.RoleAssistant, "ok")
		if i == 1 {
			r.CompletionState = storage.CompletionFailed
		}
		for _, m := range []storage.Message{q, r} {
			m.ConversationID, m.ParentMessageID, m.Position = id, parent, int64(2*i+1)
			if m.Role == storage.RoleAssistant {
				m.Position++
			}
			if err := db.Messages().Create(ctx, m); err != nil {
				t.Fatal(err)
			}
			parent = &m.ID
		}
	}
	rev, err := db.Conversations().UpdateSelection(ctx, id, parent, 1)
	if err != nil {
		t.Fatal(err)
	}
	return db, mgr, StartRunInput{ConversationID: id, ExpectedRevision: rev, ClientRequestID: "test", Content: "current-input", ProviderID: a.ID(), ModelID: provider.FixtureModelID}
}

func TestAutomaticChatOutputStillBoundsSummary(t *testing.T) {
	a := newSummaryAdapter()
	a.automatic = true
	_, m, in := summaryEnvironment(t, a)
	if _, err := m.StartRun(t.Context(), in); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	if len(a.summaries) != 1 || a.summaries[0].MaxOutputTokens <= 0 || a.summaries[0].MaxOutputTokens > 300 {
		t.Fatal("expected a bounded summary within the local reserve")
	}
	if req := a.LastRequest(); req == nil || req.MaxOutputTokens != 0 {
		t.Fatal("summary budget leaked into chat")
	}
}

func TestSummaryPreviewAndRun(t *testing.T) {
	ctx := t.Context()
	a := newSummaryAdapter()
	input, output := 1300, 30
	a.result.Usage = &provider.Usage{InputTokens: &input, OutputTokens: &output}
	db, m, in := summaryEnvironment(t, a)
	edit := "local-edit"
	if err := db.Messages().SetLocalEdit(ctx, in.ConversationID, "a0", &edit); err != nil {
		t.Fatal(err)
	}
	preview, err := m.Preview(ctx, in.ConversationID, a.ID(), in.ModelID, in.Content)
	if err != nil || !preview.SummaryPending || preview.Summarized < 4 || preview.Retained+preview.Summarized != 28 || preview.Omitted != 2 {
		t.Fatal("unexpected history accounting", err)
	}
	if s, err := db.Conversations().Summary(ctx, in.ConversationID); err != nil || s.Text != "" || len(a.summaries) != 0 || a.CallCount() != 0 {
		t.Fatal("preview must have no side effects", err)
	}
	run, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	if len(a.summaries) != 1 || a.CallCount() != 1 {
		t.Fatal("expected one summary and one regular request")
	}
	gen := a.summaries[0]
	if len(gen.Tools) != 0 || len(gen.Messages) != 1 || gen.Messages[0].Role != storage.RoleUser || gen.Model.ModelID != in.ModelID ||
		!strings.Contains(gen.Messages[0].Content, "record-00") {
		t.Fatal("unexpected summary source or capabilities")
	}
	for _, text := range []string{"record-01", "record-14", edit, in.Content} {
		if strings.Contains(gen.Messages[0].Content, text) {
			t.Fatal("leaked excluded or recent content")
		}
	}
	cache, err := db.Conversations().Summary(ctx, in.ConversationID)
	if err != nil || cache.MessageCount != preview.Summarized || cache.Text != a.notes {
		t.Fatal("summary missing", err)
	}
	last := a.LastRequest()
	if len(last.Messages) != preview.Retained+3 || last.Messages[0].Role != storage.RoleUser ||
		last.Messages[1].Role != storage.RoleAssistant || !strings.Contains(last.Messages[1].Content, a.notes) ||
		last.Messages[len(last.Messages)-1].Content != in.Content || strings.Contains(last.Instructions, a.notes) {
		t.Fatal("summary broke the pinned input or acquired system authority")
	}
	for _, msg := range last.Messages[2:] {
		if strings.Contains(msg.Content, "record-00") {
			t.Fatal("summarized content was sent twice")
		}
	}
	events, err := db.Runs().ListEventsAfter(ctx, run, 0)
	if err != nil {
		t.Fatal(err)
	}
	var billed int
	for _, ev := range events {
		if strings.Contains(string(ev.Payload), a.notes) {
			t.Fatal("summary leaked into event log")
		}
		if ev.Kind == storage.EventUsage {
			var u struct {
				Summary, Applied bool
				Input, Output    int
			}
			if err := json.Unmarshal(ev.Payload, &u); err != nil {
				t.Fatal(err)
			}
			if u.Summary && u.Applied && u.Input == input && u.Output == output {
				billed++
			}
		}
	}
	msgs, err := db.Messages().ListByConversation(ctx, in.ConversationID)
	if err != nil || len(msgs) != 32 || billed != 1 || !strings.Contains(joinTextParts(msgs[0].Parts), "record-00") || joinTextParts(msgs[31].Parts) != "answer" {
		t.Fatal("changed transcript or lost usage", err)
	}
	preview, err = m.Preview(ctx, in.ConversationID, a.ID(), in.ModelID, "another")
	if err != nil || preview.SummaryPending || preview.Summarized != cache.MessageCount {
		t.Fatal("did not reuse summary", err)
	}
	// New input forces an incremental update, not a replay of the old prefix.
	in.Content = strings.Repeat("y", 2400)
	in.ClientRequestID = "incremental"
	conv, err := db.Conversations().Get(ctx, in.ConversationID)
	if err != nil {
		t.Fatal(err)
	}
	in.ExpectedRevision = conv.SelectionRevision
	if _, err := m.StartRun(ctx, in); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	if len(a.summaries) != 2 || a.CallCount() != 2 {
		t.Fatal("incremental update missing")
	}
	data := a.summaries[1].Messages[0].Content
	if !strings.Contains(data, a.notes) || strings.Contains(data, "record-00") || !strings.Contains(data, "record-10") {
		t.Fatal("wrong incremental range")
	}
}

func TestSummaryFailureKeepsPlainSuffix(t *testing.T) {
	for _, tc := range []string{"empty", "length", "error", "tool", "oversize", "budget", "cancel"} {
		t.Run(tc, func(t *testing.T) {
			ctx := t.Context()
			a := newSummaryAdapter()
			switch tc {
			case "empty":
				a.notes = " "
			case "length":
				a.result.StopReason = "length"
			case "error":
				a.result.Err = apperr.New(apperr.CodeProviderTimeout, "provider.timeout")
			case "tool":
				a.propose = true
			case "oversize":
				a.notes = strings.Repeat("x", maxSummaryBytes+1)
			case "budget":
				a.notes = strings.Repeat("x", 3800)
			case "cancel":
				a.started = make(chan struct{})
			}
			db, m, in := summaryEnvironment(t, a)
			id, err := m.StartRun(ctx, in)
			if err != nil {
				t.Fatal(err)
			}
			if tc == "cancel" {
				select {
				case <-a.started:
				case <-time.After(5 * time.Second):
					t.Fatal("summary not started")
				}
				if _, err := m.CancelRun(ctx, id); err != nil {
					t.Fatal(err)
				}
			}
			m.Wait()
			run, err := db.Runs().Get(ctx, id)
			if err != nil {
				t.Fatal(err)
			}
			if s, err := db.Conversations().Summary(ctx, in.ConversationID); err != nil || s.Text != "" || len(a.summaries) != 1 {
				t.Fatal("cached invalid result", err)
			}
			if tc == "cancel" {
				if run.Status != storage.RunStatusCancelled || a.CallCount() != 0 {
					t.Fatal("continued after cancellation")
				}
				return
			}
			req := a.LastRequest()
			if run.Status != storage.RunStatusCompleted || a.CallCount() != 1 || len(req.Messages) != 21 ||
				!strings.Contains(req.Messages[0].Content, "record-05") || req.Messages[20].Content != in.Content {
				t.Fatal("failed to restore the longest fitting suffix")
			}
		})
	}
}

func TestSummaryCacheScopeAndToolBudget(t *testing.T) {
	ctx := t.Context()
	a := newSummaryAdapter()
	db, m, in := summaryEnvironment(t, a)
	model, err := a.ResolveModel(ctx, in.ModelID)
	if err != nil {
		t.Fatal(err)
	}
	bot, err := db.Bots().Get(ctx, sqlite.DefaultBotID)
	if err != nil {
		t.Fatal(err)
	}
	bot.Instructions = "private-instructions"
	messages, err := db.Messages().ListByConversation(ctx, in.ConversationID)
	if err != nil {
		t.Fatal(err)
	}
	branch := append(messages, msg("current", storage.RoleUser, "ephemeral skill or quote"))
	plan, err := m.buildRequest(ctx, "test", in.ConversationID, bot, model, a, branch, storage.TriggerInteractive)
	if err != nil || plan.pending == nil {
		t.Fatal("missing plan", err)
	}
	compact, _, ok := plan.pending.run(ctx, a)
	if !ok {
		t.Fatal("failed to make summary")
	}
	if strings.Contains(a.summaries[0].Instructions, bot.Instructions) || strings.Contains(a.summaries[0].Messages[0].Content, "ephemeral") {
		t.Fatal("summarizer received transient context")
	}
	record := plan.pending.record
	if err := db.Conversations().SaveSummary(ctx, record); err != nil {
		t.Fatal(err)
	}
	history := eligibleHistory(branch)
	if !validSummary(record, history, bot, model) {
		t.Fatal("unexpected cache miss")
	}
	nextModel := model
	nextModel.ModelID = "other"
	nextBot := bot
	nextBot.Revision++
	if validSummary(record, history, bot, nextModel) || validSummary(record, history, nextBot, model) ||
		validSummary(record, history[:record.MessageCount-1], bot, model) {
		t.Fatal("reused across model, Bot revision or shorter branch")
	}
	other := *history[0]
	other.ID = "sibling"
	history[0] = &other
	if validSummary(record, history, bot, model) {
		t.Fatal("reused after branch change")
	}
	other.ID = messages[0].ID
	other.Parts = []storage.MessagePart{{Kind: storage.PartKindText, Content: "changed"}}
	if validSummary(record, history, bot, model) {
		t.Fatal("reused after source changed")
	}
	branch[0].ID = "different-branch"
	changed, err := m.buildRequest(ctx, "test", in.ConversationID, bot, model, a, branch, storage.TriggerInteractive)
	if err != nil || changed.pending == nil || strings.Contains(changed.pending.generate.Messages[0].Content, a.notes) {
		t.Fatal("sibling contaminated replacement summary", err)
	}

	// The summary must not prevent fitting the current tool exchange.
	ex := toolExchange{proposal: provider.ToolProposal{CallID: "tool-1"}, content: strings.Repeat("r", 2400)}
	next, err := buildNextToolStepRequest(ctx, a, compact, "", []toolExchange{ex}, resolveInputCapacity(model.Capabilities))
	if err != nil || len(next.Messages) < 3 || next.Messages[0].Role != storage.RoleUser || next.Messages[len(next.Messages)-1].ToolCallID != "tool-1" {
		t.Fatal("broken tool follow-up", err)
	}
	for _, msg := range next.Messages {
		if strings.Contains(msg.Content, a.notes) {
			t.Fatal("orphaned summary after tool call")
		}
	}
	// Full original history wins as soon as the window grows.
	model.Capabilities.ContextWindow *= 4
	full, err := m.buildRequest(ctx, "test", in.ConversationID, bot, model, a, branch, storage.TriggerInteractive)
	if err != nil || full.pending != nil || full.summarized != 0 || len(full.Messages) != len(history)+1 {
		t.Fatal("summary displaced original history unnecessarily", err)
	}
}

func TestSummaryWindowReductionMarksGap(t *testing.T) {
	ctx := t.Context()
	a := newSummaryAdapter()
	db, m, in := summaryEnvironment(t, a)
	id, err := m.StartRun(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	m.Wait()
	run, err := db.Runs().Get(ctx, id)
	if err != nil || run.Status != storage.RunStatusCompleted {
		t.Fatal("seed run failed", err)
	}
	cached, err := db.Conversations().Summary(ctx, in.ConversationID)
	if err != nil || cached.MessageCount == 0 {
		t.Fatal("missing seed summary", err)
	}
	conv, err := db.Conversations().Get(ctx, in.ConversationID)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate switching from a large to a small window. The archive is too
	// large even for a separate summary request.
	parent := conv.ActiveLeafMessageID
	for i, extra := range []storage.Message{
		msg("archive", storage.RoleUser, strings.Repeat("z", 20000)),
		msg("ack", storage.RoleAssistant, "ok"),
		msg("recent", storage.RoleUser, "recent-fact"),
		msg("recent-ack", storage.RoleAssistant, "ok"),
	} {
		extra.Position = int64(33 + i)
		extra.ParentMessageID = parent
		extra.ConversationID = conv.ID
		if err := db.Messages().Create(ctx, extra); err != nil {
			t.Fatal(err)
		}
		parent = &extra.ID
	}
	rev, err := db.Conversations().UpdateSelection(ctx, conv.ID, parent, conv.SelectionRevision)
	if err != nil {
		t.Fatal(err)
	}
	p, err := m.Preview(ctx, conv.ID, a.ID(), in.ModelID, "recall")
	if err != nil || p.SummaryPending || p.Summarized != cached.MessageCount || p.Retained != 2 || p.Omitted != 36-p.Summarized-2 {
		t.Fatal("gap was hidden or counted as summarized", err)
	}
	in.ClientRequestID = "gap"
	in.ExpectedRevision = rev
	if _, err = m.StartRun(ctx, in); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	last := a.LastRequest()
	if len(a.summaries) != 1 || len(last.Messages) != 5 || !strings.Contains(last.Messages[0].Content, "omitted") ||
		!strings.Contains(last.Messages[1].Content, a.notes) || last.Messages[2].Content != "recent-fact" {
		t.Fatal("oversized range triggered a repeat call or displaced recent history")
	}
}

func TestTruncatedRollupKeepsVerifiedPrefixAndFullSuffix(t *testing.T) {
	ctx := t.Context()
	a := newSummaryAdapter()
	db, m, in := summaryEnvironment(t, a)
	bot, err := db.Bots().Get(ctx, sqlite.DefaultBotID)
	if err != nil {
		t.Fatal(err)
	}
	history, err := db.Messages().ListByConversation(ctx, in.ConversationID)
	if err != nil {
		t.Fatal(err)
	}
	cached := storage.ConversationSummary{
		ConversationID: in.ConversationID, MessageCount: 2, EndMessageID: history[1].ID,
		BotRevision: bot.Revision, ProviderID: in.ProviderID, ModelID: in.ModelID,
		Version: summaryVersion, Text: "old-fact", Fingerprint: prefixFingerprint([]*storage.Message{&history[0], &history[1]}, bot.ID),
	}
	if err := db.Conversations().SaveSummary(ctx, cached); err != nil {
		t.Fatal(err)
	}
	preview, err := m.Preview(ctx, in.ConversationID, a.ID(), in.ModelID, in.Content)
	if err != nil || !preview.SummaryPending || preview.Summarized <= cached.MessageCount || len(a.summaries) != 0 {
		t.Fatal("expected a pending incremental summary", err)
	}
	a.notes = "partial-update"
	a.result.StopReason = "length"
	if _, err := m.StartRun(ctx, in); err != nil {
		t.Fatal(err)
	}
	m.Wait()
	if len(a.summaries) != 1 || a.CallCount() != 1 {
		t.Fatal("rollup failure caused a retry or suppressed the answer")
	}
	req := a.LastRequest()
	if len(req.Messages) != 23 || !req.Messages[0].Summary || !strings.Contains(req.Messages[0].Content, "6 intervening messages") ||
		!strings.Contains(req.Messages[1].Content, cached.Text) || strings.Contains(req.Messages[1].Content, a.notes) ||
		!strings.Contains(req.Messages[2].Content, "record-05") || req.Messages[22].Content != in.Content {
		t.Fatal("fallback lost the verified prefix, gap warning or longest fitting suffix")
	}
	if s, err := db.Conversations().Summary(ctx, in.ConversationID); err != nil || s.Text != cached.Text || s.Fingerprint != cached.Fingerprint {
		t.Fatal("truncated rollup replaced the verified cache", err)
	}
	// The manifest also counts the two messages from the failed original
	// exchange excluded before planning. The gap covers only eligible turns.
	calls, err := db.Conversations().Calls(ctx, in.ConversationID, 2)
	if err != nil || len(calls) != 2 || calls[1].Status != "truncated" || calls[0].Status != "completed" ||
		calls[0].Snapshot.SummaryCount != 2 || calls[0].Snapshot.SummaryFingerprint != cached.Fingerprint ||
		calls[0].Snapshot.Omitted != 8 || len(calls[0].Snapshot.MessageIDs) != 21 {
		t.Fatal("manifest described the preview instead of the actual fallback", err)
	}
}
