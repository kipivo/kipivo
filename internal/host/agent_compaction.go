package host

import (
	"context"
	"strings"
	"time"

	"kipivo/internal/ai"
	"kipivo/internal/ai/provider"
)

const (
	compactionMinMessages = 8 // at least 4 (user, assistant) pairs before summarizing
	compactionKeepRecent  = 4 // preserve newest 2 (user, assistant) pairs verbatim
	compactionMaxSummary  = 4096
)

const compactionSystemPrompt = `Summarize the earlier conversation turns into a concise structured handoff for continuing the coding session.
Use these four short sections:
## Goals
## Constraints & Preferences
## Completed Work
## Open Items & Next Steps
Keep exact file paths, symbol names, decisions, and error messages. Omit verbose tool dumps. Never include secrets or API keys.`

// compactSessionMessages summarizes older turns via the active model while
// keeping the newest 2 (user, assistant) pairs verbatim. If the summary call
// fails, it returns false so the caller falls back to pair trimming.
func compactSessionMessages(ctx context.Context, lm provider.LanguageModel, msgs []ai.ModelMessage) ([]ai.ModelMessage, bool) {
	if lm == nil || len(msgs) < compactionMinMessages {
		return msgs, false
	}
	split := len(msgs) - compactionKeepRecent
	if split < 2 {
		return msgs, false
	}
	var transcript strings.Builder
	for _, m := range msgs[:split] {
		transcript.WriteString(strings.ToUpper(m.Role))
		transcript.WriteString(": ")
		text := m.Content
		if text == "" {
			for _, p := range m.Parts {
				if p.Type == "text" {
					text += p.Text
				}
			}
		}
		if len(text) > 2000 {
			text = text[:2000] + "...[truncated]"
		}
		transcript.WriteString(text)
		transcript.WriteString("\n\n")
	}

	cctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	maxOut := 1024
	maxRetries := 0
	res, err := ai.GenerateText(cctx, ai.GenerateTextOptions{
		Model: lm,
		PromptOptions: ai.PromptOptions{
			System:   &ai.Instructions{Text: compactionSystemPrompt},
			Messages: []ai.ModelMessage{ai.UserMessage(transcript.String())},
		},
		CallSettings: ai.CallSettings{MaxOutputTokens: &maxOut},
		MaxRetries:   &maxRetries,
	})
	if err != nil {
		return msgs, false
	}
	summary := strings.TrimSpace(res.Text())
	if summary == "" {
		return msgs, false
	}
	if len(summary) > compactionMaxSummary {
		summary = summary[:compactionMaxSummary]
	}
	compacted := make([]ai.ModelMessage, 0, 2+compactionKeepRecent)
	compacted = append(compacted,
		ai.UserMessage("<conversation_summary>\n"+summary+"\n</conversation_summary>"),
		ai.AssistantMessage("Understood. Continuing from the summarized context."),
	)
	compacted = append(compacted, msgs[split:]...)
	return compacted, true
}
