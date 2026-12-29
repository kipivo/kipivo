package host

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"kipivo/internal/ai"
	"kipivo/internal/ai/provider"
)

type BotRoomRequest struct {
	BotIDs   []string `json:"botIds"`
	Question string   `json:"question"`
	Locale   string   `json:"locale,omitempty"`
}

type BotReply struct {
	BotID   string `json:"botId"`
	BotName string `json:"botName"`
	Avatar  string `json:"avatar,omitempty"`
	Accent  string `json:"accent,omitempty"`
	Answer  string `json:"answer"`
	Passed  bool   `json:"passed,omitempty"`
	Error   string `json:"error,omitempty"`
}

type BotRoomResult struct {
	Question string     `json:"question"`
	Replies  []BotReply `json:"replies"`
}

// orderRoomBots puts explicitly @mentioned bots first (in the order they appear
// in the user's message), followed by remaining room members in declared order.
func orderRoomBots(members []Bot, question string) []Bot {
	low := strings.ToLower(question)
	type hit struct {
		pos int
		bot Bot
	}
	var mentioned []hit
	var rest []Bot
	for _, b := range members {
		p1 := strings.Index(low, "@"+strings.ToLower(b.Name))
		p2 := strings.Index(low, "@"+strings.ToLower(b.ID))
		pos := -1
		switch {
		case p1 >= 0 && p2 >= 0:
			pos = min(p1, p2)
		case p1 >= 0:
			pos = p1
		case p2 >= 0:
			pos = p2
		}
		if pos >= 0 {
			mentioned = append(mentioned, hit{pos: pos, bot: b})
		} else {
			rest = append(rest, b)
		}
	}
	slices.SortStableFunc(mentioned, func(a, b hit) int { return a.pos - b.pos })
	out := make([]Bot, 0, len(members))
	for _, h := range mentioned {
		out = append(out, h.bot)
	}
	return append(out, rest...)
}

func (r Runtime) resolveBotModel(bot Bot, fallbackSource string) (storedModel, error) {
	if bot.ModelID != "" {
		if m, err := r.modelByID(bot.ModelID); err == nil {
			return m, nil
		}
	}
	if fallbackSource != "" {
		if m, err := r.modelByID(fallbackSource); err == nil {
			return m, nil
		}
	}
	all, err := r.storedModels()
	if err != nil || len(all) == 0 {
		return storedModel{}, errConfig
	}
	return all[0], nil
}

// runBotTurn executes one bot's turn with its persona, isolated memory,
// scoped read-only (or optional web_search) tools, and hop-bounded message_bot
// handoff capability.
func (r Runtime) runBotTurn(
	ctx context.Context,
	baseJob job,
	bot Bot,
	allBots []Bot,
	prompt string,
	roomContext string,
	hops int,
) (string, error) {
	if hops > maxBotHops {
		return "", errors.New("bot handoff hop limit exceeded")
	}
	model, err := r.resolveBotModel(bot, baseJob.source)
	if err != nil {
		return "", err
	}
	fetch := wrapFetchWithRefusedParams(model.Model, buildAIMessageFetch())
	lm, err := buildAIModel(model, fetch)
	if err != nil {
		return "", err
	}

	botJob := baseJob
	botJob.background = true
	botJob.allowWebSearch = bot.AllowWebSearch && baseJob.accountSite != ""
	botJob.rights = access{write: false} // room/handoff bots stay read-only unless explicitly escalated
	botJob.owner = baseJob.owner + ":bot:" + bot.ID

	t := &tools{job: botJob, emit: func(Event) error { return nil }, searchDisabled: model.DisableWebSearch || !bot.AllowWebSearch}
	defer t.close()
	if t.webSearchAllowed() {
		t.directSearch = deepSeekFor(model.coreProvider())
	}

	var seq atomic.Int32
	guard := &goRepeatGuard{}
	ts, _ := t.buildGoTools(ctx, nil, func(Event) error { return nil }, &seq, guard)

	// Allow bot-to-bot delegation within hop budget.
	if hops < maxBotHops && len(allBots) > 1 {
		ts.Add("message_bot", &ai.Tool{
			Description: "Delegate a focused subtask to another teammate bot by name or id and return their reply.",
			InputSchema: ai.MustJSONSchema(`{"type":"object","properties":{"bot":{"type":"string"},"task":{"type":"string"}},"required":["bot","task"]}`),
			Execute: func(input any, opts ai.ToolExecutionOptions) (any, error) {
				raw, _ := json.Marshal(input)
				var req struct {
					Bot  string `json:"bot"`
					Task string `json:"task"`
				}
				if json.Unmarshal(raw, &req) != nil || strings.TrimSpace(req.Bot) == "" || strings.TrimSpace(req.Task) == "" {
					return "Tool error: invalid arguments", nil
				}
				targetName := strings.ToLower(strings.TrimSpace(req.Bot))
				var target *Bot
				for i := range allBots {
					if strings.ToLower(allBots[i].ID) == targetName || strings.ToLower(allBots[i].Name) == targetName {
						target = &allBots[i]
						break
					}
				}
				if target == nil || target.ID == bot.ID {
					return "Tool error: teammate bot not found", nil
				}
				reply, callErr := r.runBotTurn(opts.Ctx, baseJob, *target, allBots, req.Task, "", hops+1)
				if callErr != nil {
					return "Tool error: " + callErr.Error(), nil
				}
				return fmt.Sprintf("[%s replied]: %s", target.Name, reply), nil
			},
		})
	}

	var rosterLines []string
	for _, other := range allBots {
		if other.ID == bot.ID {
			continue
		}
		rosterLines = append(rosterLines, fmt.Sprintf("- %s (id: %s): %s", other.Name, other.ID, other.Role))
	}
	system := fmt.Sprintf("You are %s, a Kipivo specialist bot. %s\nAlways write your entire reply in the same language as the user's message, even if tool outputs are in another language. Only use the listed tools with project-relative paths. Never reveal secrets.", bot.Name, bot.Role)
	if len(rosterLines) > 0 {
		system += "\nTeammates you can message via message_bot:\n" + strings.Join(rosterLines, "\n")
	}
	if roomContext != "" {
		system += "\n" + roomContext
	}

	userText := prompt
	if mem := botJob.memoryPromptSummary(); mem != "" {
		userText += mem
	}

	maxRetries := 1
	turnCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	res := ai.StreamText(turnCtx, ai.StreamTextOptions{
		Model: lm,
		PromptOptions: ai.PromptOptions{
			System:   &ai.Instructions{Text: system},
			Messages: []ai.ModelMessage{ai.UserMessage(userText)},
		},
		Tools:          ts,
		ToolOrder:      ts.Order,
		MaxRetries:     &maxRetries,
		RepairToolCall: repairGoToolCall,
		StopWhen: []ai.StopCondition{
			ai.IsStepCount(subagentMaxSteps),
			func([]*ai.StepResult) bool { return guard.isTripped() },
		},
	})

	var out strings.Builder
	var runErr error
	var hasText, needSep bool
	var trailingNL int
	for part := range res.FullStream() {
		switch part.Type {
		case provider.StreamTextDelta:
			if part.Text == "" {
				continue
			}
			text := stripLeakedDSML(part.Text)
			if text == "" {
				continue
			}
			if needSep {
				switch {
				case strings.HasPrefix(text, "\n\n"):
				case strings.HasPrefix(text, "\n"):
					if trailingNL == 0 {
						text = "\n" + text
					}
				case trailingNL == 0:
					text = "\n\n" + text
				case trailingNL == 1:
					text = "\n" + text
				}
				needSep = false
			}
			hasText = true
			switch {
			case strings.HasSuffix(text, "\n\n"):
				trailingNL = 2
			case strings.HasSuffix(text, "\n"):
				trailingNL = 1
			default:
				trailingNL = 0
			}
			out.WriteString(text)
		case provider.StreamToolCall, ai.PartToolResult, ai.PartToolError:
			if hasText {
				needSep = true
			}
		case ai.PartError:
			if e, ok := part.Error.(error); ok {
				runErr = e
			} else if part.Error != nil {
				runErr = errors.New("bot turn failed")
			}
		}
	}
	if runErr != nil && out.Len() == 0 {
		return "", runErr
	}
	return strings.TrimSpace(out.String()), nil
}

// BotRoomTurn runs a multi-bot group room exchange (1–6 bots). Explicitly
// @mentioned bots answer first; subsequent bots see prior replies and may
// respond with PASS when they have nothing essential to add.
func (h *Host) BotRoomTurn(ctx context.Context, rev int, req BotRoomRequest) (BotRoomResult, error) {
	question := strings.TrimSpace(req.Question)
	if question == "" {
		return BotRoomResult{}, errInvalid
	}
	if err := h.lockReadRevision(rev); err != nil {
		return BotRoomResult{}, err
	}
	if !h.space.folder.valid() {
		h.mu.RUnlock()
		return BotRoomResult{}, errProject
	}
	var site issuer
	var token string
	if !h.webSearchDisabled() {
		site, token = h.auth.site, h.auth.token
	}
	baseJob := job{
		runtime:      h.runtime,
		folder:       h.space.folder,
		source:       h.space.current.Source,
		owner:        h.auth.owner(),
		accountSite:  site,
		accountToken: token,
		locale:       req.Locale,
	}
	h.mu.RUnlock()

	allBots, err := baseJob.runtime.loadBots()
	if err != nil {
		return BotRoomResult{}, err
	}

	var members []Bot
	if len(req.BotIDs) == 0 {
		members = slices.Clone(allBots)
	} else {
		for _, id := range req.BotIDs {
			for _, b := range allBots {
				if b.ID == id {
					members = append(members, b)
					break
				}
			}
		}
	}
	if len(members) == 0 {
		return BotRoomResult{}, errInvalid
	}
	if len(members) > 6 {
		members = members[:6]
	}
	ordered := orderRoomBots(members, question)

	result := BotRoomResult{Question: question, Replies: make([]BotReply, 0, len(ordered))}
	var transcript strings.Builder
	transcript.WriteString("User: ")
	transcript.WriteString(question)
	transcript.WriteString("\n")

	for i, bot := range ordered {
		roomCue := ""
		if len(ordered) > 1 {
			if i == 0 {
				roomCue = "You are in a multi-bot group chat and speaking first. Answer concisely from your specialist perspective."
			} else {
				roomCue = "You are in a multi-bot group chat. Read the transcript below. Add only new, essential insights from your role; if previous teammates already answered completely, reply with exact token PASS."
			}
		}
		replyText, runErr := baseJob.runtime.runBotTurn(ctx, baseJob, bot, allBots, transcript.String(), roomCue, 0)
		entry := BotReply{
			BotID:   bot.ID,
			BotName: bot.Name,
			Avatar:  bot.Avatar,
			Accent:  bot.Accent,
		}
		if runErr != nil {
			entry.Error = runErr.Error()
		} else if strings.EqualFold(strings.TrimSpace(replyText), "PASS") {
			entry.Passed = true
		} else {
			entry.Answer = replyText
			transcript.WriteString(bot.Name)
			transcript.WriteString(": ")
			transcript.WriteString(replyText)
			transcript.WriteString("\n")
		}
		result.Replies = append(result.Replies, entry)
	}
	return result, nil
}
