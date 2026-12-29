package host

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"time"

	"kipivo/internal/ai"
	"kipivo/internal/ai/provider"
)

const (
	subagentMaxSteps   = 8
	subagentMaxBytes   = 16 << 10
	subagentMaxTimeout = 2 * time.Minute
)

// runReadOnlySubagent executes a focused read-only investigation or review
// subtask in an isolated ai.StreamText loop sharing the parent's cancellation.
// Depth is capped at 1 (subagents never receive the subagent tool or write tools).
func (t *tools) runReadOnlySubagent(ctx context.Context, lm provider.LanguageModel, raw json.RawMessage) (string, error) {
	var in struct {
		Task string `json:"task"`
	}
	if err := json.Unmarshal(raw, &in); err != nil || strings.TrimSpace(in.Task) == "" {
		return "", errInvalid
	}
	subCtx, cancel := context.WithTimeout(ctx, subagentMaxTimeout)
	defer cancel()

	// Build a strictly read-only toolset (no write, no propose_task, no nested subagent).
	subJob := t.job
	subJob.background = true
	subJob.rights = access{}
	subTools := &tools{job: subJob, emit: func(Event) error { return nil }, searchDisabled: true}
	var seq atomic.Int32
	guard := &goRepeatGuard{}
	ts := &ai.ToolSet{Tools: map[string]*ai.Tool{}}
	builtinDefs := []struct {
		name, desc, schema string
	}{
		{"files", "Find project files matching a query", `{"type":"object","properties":{"query":{"type":"string"},"scope":{"type":"string"}},"required":["query"]}`},
		{"search", "Search text in project files", `{"type":"object","properties":{"query":{"type":"string"},"scope":{"type":"string"}},"required":["query"]}`},
		{"git_summary", "Inspect git branch, status, and changed files", `{"type":"object","properties":{}}`},
		{"read_file", "Read a UTF-8 project file (supports optional 1-based line offset and limit)", `{"type":"object","properties":{"path":{"type":"string"},"offset":{"type":"integer","minimum":1},"limit":{"type":"integer","minimum":1}},"required":["path"]}`},
		{"list_directory", "List files and subdirectories in a project directory", `{"type":"object","properties":{"path":{"type":"string"},"offset":{"type":"integer","minimum":0},"cursor":{"type":"string"}}}`},
		{"outline", "Get symbol outline of a project source file", `{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}`},
		{"find_definition", "Find syntax-level symbol definitions by exact name", `{"type":"object","properties":{"query":{"type":"string"},"path":{"type":"string"},"offset":{"type":"integer","minimum":0}},"required":["query"]}`},
		{"find_references", "Find syntax-level identifier references by exact name", `{"type":"object","properties":{"query":{"type":"string"},"path":{"type":"string"},"offset":{"type":"integer","minimum":0}},"required":["query"]}`},
	}
	for _, b := range builtinDefs {
		toolName := b.name
		ts.Add(toolName, &ai.Tool{
			Description: b.desc,
			InputSchema: ai.MustJSONSchema(b.schema),
			Execute: func(input any, opts ai.ToolExecutionOptions) (any, error) {
				encoded, err := json.Marshal(input)
				if err != nil {
					encoded = []byte("{}")
				}
				_ = seq.Add(1)
				res, callErr := subTools.runBuiltinReadTool(opts.Ctx, toolName, encoded)
				if callErr != nil {
					return "Tool error: " + callErr.Error(), nil
				}
				if warn, stop := guard.record(toolName, string(encoded), res); stop {
					return res + "\n[System: stopping repeated tool loop; summarize findings now.]", nil
				} else if warn {
					return res + "\n[System: repeated identical tool call; adjust query or summarize.]", nil
				}
				return res, nil
			},
		})
	}

	maxRetries := 1
	res := ai.StreamText(subCtx, ai.StreamTextOptions{
		Model: lm,
		PromptOptions: ai.PromptOptions{
			System: &ai.Instructions{
				Text: "You are a read-only Kipivo research subagent. Investigate the assigned subtask using the listed project tools and return a concise, factual summary with exact file paths and line numbers. Never invent files or reveal secrets.",
			},
			Messages: []ai.ModelMessage{ai.UserMessage(strings.TrimSpace(in.Task))},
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
	var subErr error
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
				subErr = e
			} else if part.Error != nil {
				subErr = errors.New("subagent failed")
			}
		}
	}
	if subErr != nil && out.Len() == 0 {
		return "", subErr
	}
	text := strings.TrimSpace(out.String())
	if len(text) > subagentMaxBytes {
		text = text[:subagentMaxBytes] + "\n[truncated]"
	}
	if text == "" {
		return "Subagent completed with no output.", nil
	}
	return text, nil
}
