package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/chat"
	"kipivo.local/kipivo/internal/permissions"
	"kipivo.local/kipivo/internal/piworker"
	"kipivo.local/kipivo/internal/storage"
	"kipivo.local/kipivo/internal/tools"
)

// These routes exist only for an explicit user turn. They are never placed in
// Pi's tool catalog, inferred from assistant output or expanded in child jobs.
const (
	sendBot      = delegationPrefix + "direct"
	sendSession  = delegationPrefix + "session"
	quoteSession = delegationPrefix + "reference"
)

type addressPlan struct {
	task       string
	recipients []recipient
	quote      *reference
}

type recipient struct {
	byID    bool
	bot     storage.BotPartner
	session *storage.Conversation
}

type reference struct {
	title    string
	id       string
	revision int64
	lines    []string
	more     bool
	excerpt  string
}

func addressError(key string) error {
	return apperr.New(apperr.CodeToolDenied, "bot."+key)
}

func addressToken(text string) (token, rest string) {
	i := strings.IndexFunc(text, unicode.IsSpace)
	if i < 0 {
		return text, ""
	}
	return text[:i], strings.TrimSpace(text[i:])
}

func addressed(text string) bool {
	return strings.HasPrefix(text, "@") || strings.HasPrefix(text, "conv_") || strings.HasPrefix(text, "#conv_")
}

func parseAddress(ctx context.Context, tx storage.Tx, source storage.Conversation, text string) (*addressPlan, error) {
	text = strings.TrimSpace(text)
	if !addressed(text) {
		return nil, nil
	}
	plan := &addressPlan{}
	seen := map[string]bool{}
	var bots []storage.Bot
	for addressed(text) {
		token, rest := addressToken(text)
		text = rest
		if strings.HasPrefix(token, "#") {
			if plan.quote != nil {
				return nil, addressError("invalid_address")
			}
			ref, err := readReference(ctx, tx, source.ID, token[1:])
			if err != nil {
				return nil, err
			}
			plan.quote = ref
			continue
		}
		if len(plan.recipients) >= maxDelegations {
			return nil, addressError("invalid_address")
		}
		name := strings.TrimPrefix(token, "@")
		var dest recipient
		key := name
		if strings.HasPrefix(name, "conv_") {
			c, err := addressConversation(ctx, tx, source.ID, name)
			if err != nil {
				return nil, err
			}
			dest.session = &c
			name = c.BotID
		}
		if bots == nil {
			var err error
			bots, err = tx.Bots().List(ctx)
			if err != nil {
				return nil, err
			}
		}
		for _, bot := range bots {
			if name == "" || (bot.ID != name && (dest.session != nil || bot.Name != name)) {
				continue
			}
			if dest.bot.ID != "" {
				return nil, addressError("ambiguous_bot")
			}
			dest.byID = dest.session == nil && bot.ID == name
			dest.bot = storage.BotPartner{ID: bot.ID, Name: bot.Name, Revision: bot.Revision, DefaultModelRef: bot.DefaultModelRef}
		}
		if dest.bot.ID == "" || (dest.session == nil && dest.bot.ID == source.BotID) {
			return nil, addressError("unknown_recipient")
		}
		if dest.session == nil {
			key = dest.bot.ID
		}
		if seen[key] {
			return nil, addressError("invalid_address")
		}
		seen[key] = true
		plan.recipients = append(plan.recipients, dest)
	}
	if text == "" || !utf8.ValidString(text) || utf8.RuneCountInString(text) > 4000 || strings.ContainsRune(text, 0) {
		return nil, addressError("invalid_address")
	}
	for _, r := range plan.recipients {
		if r.session != nil && plan.quote != nil && r.session.ID == plan.quote.id {
			return nil, addressError("invalid_address")
		}
	}
	plan.task = text
	return plan, nil
}

func addressConversation(ctx context.Context, tx storage.Tx, source, id string) (storage.Conversation, error) {
	c, err := tx.Conversations().Get(ctx, id)
	if err != nil || c.ID == source {
		return storage.Conversation{}, addressError("invalid_session")
	}
	active, err := tx.Runs().FindActiveByConversation(ctx, id)
	if err != nil {
		return storage.Conversation{}, err
	}
	if active != nil {
		return storage.Conversation{}, addressError("session_busy")
	}
	return c, nil
}

const maxReferenceBytes = 12 << 10
const maxReferenceLines = 12

// Only immutable, completed text on the selected branch. No system prompts,
// drafts, local edits, attachment contents, tool traces or private Bot context.
func readReference(ctx context.Context, tx storage.Tx, source, id string) (*reference, error) {
	c, err := addressConversation(ctx, tx, source, id)
	if err != nil {
		return nil, err
	}
	if c.ActiveLeafMessageID == nil {
		return nil, addressError("empty_reference")
	}
	messages, err := tx.Messages().ListByConversation(ctx, id)
	if err != nil {
		return nil, err
	}
	branch, err := chat.WalkBranch(id, messages, *c.ActiveLeafMessageID)
	if err != nil {
		return nil, err
	}
	q := &reference{id: c.ID, title: c.Title, revision: c.SelectionRevision}
	for i := len(branch) - 1; i >= 0; i-- {
		msg := branch[i]
		if msg.CompletionState != storage.CompletionComplete || (msg.Role != storage.RoleUser && msg.Role != storage.RoleAssistant) {
			continue
		}
		body := strings.TrimSpace(joinTextParts(msg.Parts))
		if body == "" {
			continue
		}
		if len(q.lines) >= maxReferenceLines {
			q.more = true
			break
		}
		line, cut, _ := storage.TruncateUTF8(string(msg.Role)+": "+body+"\n", maxReferenceBytes)
		q.lines = append(q.lines, line)
		if cut {
			q.more = true
			break
		}
	}
	if len(q.lines) == 0 {
		return nil, addressError("empty_reference")
	}
	return q, nil
}

// The worker chooses excerpt lengths and labels without seeing the source
// conversation. Freeze this exact projection for review and delivery.
func (q *reference) project(ctx context.Context, w *piworker.Session) error {
	sizes := make([]int, len(q.lines))
	for i, line := range q.lines {
		sizes[i] = len(line)
	}
	var choice struct {
		Bytes             []int
		Header, Separator string
	}
	args := map[string]any{"lines": sizes, "more": q.more, "maxBytes": maxReferenceBytes, "maxLines": maxReferenceLines}
	if err := decide(ctx, w, "reference", args, &choice, nil); err != nil {
		return err
	}
	if len(choice.Bytes) == 0 || len(choice.Bytes) > len(q.lines) || !validText(choice.Header, 512) || !validText(choice.Separator, 128) {
		return policyError(ctx, piworker.ErrProtocol)
	}
	var b strings.Builder
	b.WriteString(choice.Header)
	remaining := maxReferenceBytes
	for i := len(choice.Bytes) - 1; i >= 0; i-- {
		n := choice.Bytes[i]
		if n <= 0 || n > remaining || n > sizes[i] {
			return policyError(ctx, piworker.ErrProtocol)
		}
		remaining -= n
		text, _, _ := storage.TruncateUTF8(q.lines[i], n)
		b.WriteString(text)
	}
	b.WriteString(choice.Separator)
	q.excerpt = b.String()
	return nil
}

func (q *reference) check(ctx context.Context, tx storage.Tx, source string) error {
	if q == nil {
		return nil
	}
	current, err := readReference(ctx, tx, source, q.id)
	if err != nil || current.id != q.id || current.title != q.title || current.revision != q.revision || current.more != q.more || !slices.Equal(current.lines, q.lines) {
		return addressError("session_changed")
	}
	return nil
}

func (q *reference) withTask(task string) string {
	if q == nil {
		return task
	}
	return q.excerpt + task
}

func (r recipient) check(ctx context.Context, tx storage.Tx, parent storage.Run) error {
	bot, err := tx.Bots().Get(ctx, r.bot.ID)
	if err != nil || bot.Revision != r.bot.Revision || bot.DefaultModelRef != r.bot.DefaultModelRef {
		return unavailable()
	}
	if r.session != nil {
		c, err := addressConversation(ctx, tx, parent.ConversationID, r.session.ID)
		if err != nil || c.BotID != bot.ID || c.SelectionRevision != r.session.SelectionRevision || c.Title != r.session.Title {
			return addressError("session_changed")
		}
	}
	return nil
}

// Ask through the same one-use, cancellable review as a model handoff. The
// excerpt is in the pending review only. Durable tool events contain metadata.
func (m *Manager) reviewAddress(ctx context.Context, ar *activeRun, state *runExecutionState, plan *addressPlan, r *recipient) (tools.ValidatedCall, bool, error) {
	run := ar.team.run
	name := quoteSession
	summary := "当前对话"
	model := run.ProviderID + ":" + run.ModelID
	if r != nil {
		name = sendBot
		summary = r.bot.Name
		if r.byID {
			summary += " (" + r.bot.ID + ")"
		}
		if r.bot.DefaultModelRef != "" {
			model = r.bot.DefaultModelRef
		}
		if r.session != nil {
			name = sendSession
			summary += fmt.Sprintf(" · %s (%s)", r.session.Title, r.session.ID)
		}
	}
	if plan.quote != nil {
		summary += fmt.Sprintf(" · 引用 %s (#%s)", plan.quote.title, plan.quote.id)
	}
	raw, _ := json.Marshal(taskInput{Task: plan.quote.withTask(plan.task)})
	call := tools.ValidatedCall{CallID: "direct_" + uuid.NewString(), ToolName: name, Capability: tools.Capability(name), DisplaySummary: summary, Destination: model, CanonicalJSON: raw}
	bg := context.Background()
	if err := m.appendRunEvent(bg, ar, run.ID, &state.seq, storage.EventToolRequested, validatedToolPayload(call.CallID, call, nil)); err != nil {
		return call, false, err
	}
	_, eval, _, _ := m.getToolRuntime()
	decision, _, err := m.awaitToolApproval(ctx, bg, ar, run, eval, permissions.EvalRequest{}, call.CallID, call, &state.seq, &state.currentStatus)
	return call, decision.Outcome == permissions.DecisionAllow, err
}

// A direct message goes to the selected recipient verbatim. Relay the reply
// locally without asking the originating model to interpret or reroute it.
func (m *Manager) executeAddress(ctx context.Context, ar *activeRun, state *runExecutionState, plan *addressPlan) (bool, error) {
	bg := context.Background()
	path := ar.team
	if plan.quote != nil {
		if err := plan.quote.project(ctx, state.worker); err != nil {
			return false, err
		}
	}
	replied := false
	for i := 0; i < max(1, len(plan.recipients)); i++ {
		var r *recipient
		if len(plan.recipients) > 0 {
			r = &plan.recipients[i]
		}
		call, allowed, err := m.reviewAddress(ctx, ar, state, plan, r)
		if err != nil {
			return false, err
		}
		if !allowed {
			continue
		}
		var answer string
		if r == nil {
			err = m.store.WithinTx(ctx, func(ctx context.Context, tx storage.Tx) error {
				return plan.quote.check(ctx, tx, path.run.ConversationID)
			})
		} else {
			target := r.bot.ID
			if r.session != nil {
				target = r.session.ID
			}
			if !path.budget.accept(target, plan.task, true) {
				err = unavailable()
			} else {
				job := &delegatedJob{parent: path, partner: r.bot, callID: call.CallID, done: make(chan struct{}), direct: r, quote: plan.quote}
				var result tools.ToolResult
				result, err = m.delegate(ctx, job, plan.task)
				answer = result.Content
			}
		}
		if ctx.Err() != nil {
			return false, ctx.Err()
		}
		status := "completed"
		extra := map[string]any{}
		if err != nil {
			status = "failed"
			extra["errorCode"] = errorCodeOr(err, apperr.CodeProviderUnavailable)
		}
		extra["status"] = status
		if e := m.appendRunEvent(bg, ar, path.run.ID, &state.seq, storage.EventToolFinished, validatedToolPayload(call.CallID, call, extra)); e != nil {
			return false, e
		}
		if err != nil {
			return false, err
		}
		if r == nil {
			return true, nil
		}
		prefix := ""
		if replied {
			prefix = "\n\n"
		}
		if err := m.appendAssistantDelta(bg, ar, path.run, state, prefix+r.bot.Name+"\n\n"+answer); err != nil {
			return false, err
		}
		replied = true
	}
	if !replied {
		return false, apperr.New(apperr.CodeRunCancelled, "run.cancelled")
	}
	return false, nil
}
