package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

const (
	summaryVersion  = 1
	maxSummaryBytes = 4096
)

// A pending summary is only a plan. Previewing a draft must never dispatch a
// provider request or write a cache entry. Request remains usable on failure.
type requestPlan struct {
	provider.Request
	views      []planView
	summarized int
	pending    *summaryPlan
}

type summaryPlan struct {
	generate provider.Request
	record   storage.ConversationSummary
	suffix   provider.Request
	reserve  int
	label    string
}

type summaryMessage struct {
	Role storage.MessageRole `json:"role"`
	Text string              `json:"text"`
}

// Ignore selection pointers and display-only edits. A different branch with
// identical text still has different source IDs.
// Window and tool settings can change without changing the underlying facts.
// Always re-estimate the final request against the current capabilities.
func prefixFingerprint(history []*storage.Message, botID string) string {
	h := sha256.New()
	enc := json.NewEncoder(h)
	_ = enc.Encode(botID)
	for _, msg := range history {
		_ = enc.Encode([]any{msg.ID, msg.ParentMessageID, msg.Role, joinTextParts(msg.Parts)})
	}
	return hex.EncodeToString(h.Sum(nil))
}

func validSummary(s storage.ConversationSummary, history []*storage.Message, bot storage.Bot, model provider.ModelSpec) bool {
	n := s.MessageCount
	return n > 0 && n <= len(history) && s.Version == summaryVersion &&
		s.BotRevision == bot.Revision && s.ModelID == model.ModelID && s.ProviderID == model.ProviderID &&
		s.EndMessageID == history[n-1].ID && s.ConversationID == history[n-1].ConversationID &&
		history[n-1].Role == storage.RoleAssistant && validSummaryText(s.Text) &&
		s.Fingerprint == prefixFingerprint(history[:n], bot.ID)
}

func validSummaryText(text string) bool {
	return len(text) <= maxSummaryBytes && utf8.ValidString(text) && strings.TrimSpace(text) != ""
}

// Make the notes one removable historical turn. They never become system
// instructions and fitContext can drop the entire pair on a tool follow-up.
func withSummary(suffix provider.Request, record storage.ConversationSummary, label string) provider.Request {
	data, _ := json.Marshal(record.Text)
	suffix.Snapshot.SummaryEndID = record.EndMessageID
	suffix.Snapshot.SummaryCount = record.MessageCount
	suffix.Snapshot.SummaryFingerprint = record.Fingerprint
	messages := make([]provider.TurnMessage, 0, len(suffix.Messages)+2)
	messages = append(messages,
		provider.TurnMessage{Summary: true, Role: storage.RoleUser, Content: label},
		provider.TurnMessage{Role: storage.RoleAssistant, Content: string(data)})
	suffix.Messages = append(messages, suffix.Messages...)
	return suffix
}

type compactChoice struct {
	Action, Label, Instructions, FallbackLabel string
	Start, Reserve, MaxOutput                  int
}

func (m *Manager) planSummary(ctx context.Context, w *piworker.Session, adapter provider.Adapter, bot storage.Bot, history []*storage.Message, req provider.Request) (requestPlan, error) {
	plain := requestPlan{Request: req}
	omitted := len(history) + 1 - len(req.Messages)
	if omitted <= 0 || adapter.ID() == provider.FixtureProviderID {
		return plain, nil
	}
	id := history[0].ConversationID
	cached, err := m.store.Conversations().Summary(ctx, id)
	if err != nil || !validSummary(cached, history, bot, req.Model) {
		cached = storage.ConversationSummary{}
	}
	caps := req.Model.Capabilities
	capacity := resolveInputCapacity(caps)
	output := outputReserve(caps)
	args := map[string]any{
		"capacity": capacity, "history": len(history), "omitted": omitted, "cached": cached.MessageCount,
		"starts": turnStarts(req.Messages), "window": caps.ContextWindow, "output": output,
		"margin": defaultSafetyMarginTokens,
	}
	project := func(q compactChoice) (provider.Request, error) {
		if !validStart(req.Messages, q.Start) || len(q.Label) > 2048 {
			return req, piworker.ErrProtocol
		}
		suffix := req
		suffix.Messages = req.Messages[q.Start:]
		switch q.Action {
		case "suffix":
			return suffix, nil
		case "reuse":
			if cached.MessageCount == 0 || q.Start != max(0, cached.MessageCount-omitted) || q.Label == "" {
				return req, piworker.ErrProtocol
			}
			return withSummary(suffix, cached, q.Label), nil
		case "generate":
			count := omitted + q.Start
			if count <= cached.MessageCount || count > len(history) || q.Reserve <= 0 || q.Reserve >= capacity || q.Label == "" || q.Instructions == "" || len(q.Instructions) > 4096 {
				return req, piworker.ErrProtocol
			}
			if history[count-1].Role != storage.RoleAssistant {
				return provider.Request{}, nil
			}
			return summaryRequest(req, bot, cached, history[:count], q), nil
		default:
			return req, piworker.ErrProtocol
		}
	}
	var q compactChoice
	err = decide(ctx, w, "compact", args, &q, func(q compactChoice) (int, error) {
		r, err := project(q)
		if err != nil || len(r.Messages) == 0 {
			return 0, err
		}
		n, err := adapter.EstimateTokens(ctx, r)
		if err != nil || n <= 0 {
			if q.Action == "suffix" {
				return capacity + 1, nil
			}
			return 0, nil
		}
		return n, nil
	})
	if err != nil {
		return plain, err
	}
	if q.Action == "plain" {
		return plain, nil
	}
	r, err := project(q)
	if err != nil {
		return plain, policyError(ctx, err)
	}
	if q.Action == "reuse" {
		return requestPlan{Request: r, summarized: cached.MessageCount}, nil
	}
	if q.Action != "generate" || q.MaxOutput < 1 || q.MaxOutput > output || len(r.Messages) == 0 {
		return plain, policyError(ctx, piworker.ErrProtocol)
	}
	suffix := req
	suffix.Messages = req.Messages[q.Start:]
	count := omitted + q.Start
	record := storage.ConversationSummary{
		ConversationID: id, EndMessageID: history[count-1].ID, MessageCount: count,
		ProviderID: req.Model.ProviderID, ModelID: req.Model.ModelID, BotRevision: bot.Revision,
		Version: summaryVersion, Fingerprint: prefixFingerprint(history[:count], bot.ID),
	}
	// The fallback retains every raw turn that fit before compaction. A
	// verified, disjoint prefix can cover part of the gap without a retry.
	fallback := req
	if q.FallbackLabel != "" {
		if cached.MessageCount >= omitted {
			return plain, policyError(ctx, piworker.ErrProtocol)
		}
		fallback, err = project(compactChoice{Action: "reuse", Label: q.FallbackLabel})
		if err != nil {
			return plain, policyError(ctx, err)
		}
	}
	return requestPlan{Request: fallback, summarized: count, pending: &summaryPlan{generate: r, record: record, suffix: suffix, reserve: q.Reserve, label: q.Label}}, nil
}

func summaryRequest(req provider.Request, bot storage.Bot, cached storage.ConversationSummary, history []*storage.Message, q compactChoice) provider.Request {
	// Roll the previous handoff forward with only the new part of the prefix.
	data := struct {
		Previous string           `json:"previous,omitempty"`
		Messages []summaryMessage `json:"messages"`
	}{Previous: cached.Text}
	for _, msg := range history[cached.MessageCount:] {
		data.Messages = append(data.Messages, summaryMessage{Role: msg.Role, Text: joinTextParts(msg.Parts)})
	}
	payload, _ := json.Marshal(data)
	gen := provider.Request{
		RequestID: "summary_" + req.RequestID, Model: req.Model, Instructions: q.Instructions,
		Messages:        []provider.TurnMessage{{Role: storage.RoleUser, Content: string(payload)}},
		MaxOutputTokens: q.MaxOutput,
	}
	gen.Snapshot = storage.ContextSnapshot{BotRevision: bot.Revision, SummaryEndID: cached.EndMessageID, SummaryCount: cached.MessageCount, SummaryFingerprint: cached.Fingerprint}
	for _, msg := range history[cached.MessageCount:] {
		gen.Snapshot.MessageIDs = append(gen.Snapshot.MessageIDs, msg.ID)
	}
	return gen
}

func (p *summaryPlan) run(parent context.Context, adapter provider.Adapter) (provider.Request, *provider.Usage, bool) {
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	var reply strings.Builder
	var invalid bool
	outcome := adapter.Stream(ctx, p.generate, func(ev provider.StreamEvent) error {
		switch ev.Kind {
		case provider.StreamEventTextDelta:
			if reply.Len()+len(ev.TextDelta) <= maxSummaryBytes {
				reply.WriteString(ev.TextDelta)
				return nil
			}
		case provider.StreamEventUsage:
			return nil
		}
		invalid = true
		return errors.New("invalid summary response")
	})
	text := strings.TrimSpace(reply.String())
	if invalid || ctx.Err() != nil || outcome.Err != nil || outcome.StopReason != "stop" || !validSummaryText(text) {
		return provider.Request{}, outcome.Usage, false
	}
	p.record.Text = text
	req := withSummary(p.suffix, p.record, p.label)
	tokens, err := adapter.EstimateTokens(ctx, req)
	ok := err == nil && tokens > 0 && tokens <= resolveInputCapacity(req.Model.Capabilities)
	return req, outcome.Usage, ok
}
