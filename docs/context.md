# Building model context

**Context contract · D3.** See the [implemented builder](../apps/desktop/internal/agent/context.go) and [remaining file and memory work](../ROADMAP.md#bot-context). The local transcript preserves history. The Go context builder derives a bounded request for each model call, including follow-up calls after tools. Selecting a smaller model changes the derived request without changing stored messages.

## Inputs

Use the accepted run's input message, Bot revision, selected model capabilities, settings, allowed tool definitions and authorized attachment or memory references. The [message tree](conversations.md) determines ancestry. A run keeps its original path even when another view browses history. Recheck permissions and data availability before each outbound request.

## Budget

Calculate a capacity in the selected model's token units.

```text
input capacity = context window - reserved output - safety margin
history budget = input capacity - required request content
```

Include serialization overhead, instructions, tool schemas, the current user input and any required in-progress tool exchange in required content. Reserve reasoning tokens according to the adapter's accounting rules. Avoid counting a reservation twice. Use the adapter's tokenizer or a documented conservative estimate with margin. If no defensible limit is available, ask for a model configuration before sending.

### Worked example

Illustrative budgets in tokens. The required content costs 2,000 and the three prior complete turns cost 2,500, 1,800 and 1,200, oldest first.

| Model window | Reserved output | Margin | History budget | Included prior turns           |
| ------------ | --------------- | ------ | -------------- | ------------------------------ |
| 12,000       | 2,000           | 500    | 7,500          | All three, totaling 5,500      |
| 8,000        | 2,000           | 500    | 3,500          | The two newest, totaling 3,000 |

In this example the counts are held constant to show the window effect. Recount when changing adapters. If the current request alone exceeds capacity, return `CONTEXT_OVERFLOW` before provider dispatch. Offer to shorten input, deselect an attachment or choose another model.

## Selection order

1. Walk parents from the input to the root. Detect broken ancestry and reject it. Reverse the path to obtain chronological order.
2. Pin the applicable instructions and current input. Include only capabilities that are enabled for this Bot and model. Treat retrieved documents, memories and tool results as untrusted content.
3. Bound tool output at extraction. Keep a call together with its corresponding result, stable ID and source references. Mark omissions explicitly. Never splice a tool result into another branch.
4. Add complete preceding turns newest first while they fit. Stop at the first turn that would break the contiguous suffix. Present retained turns in chronological order. Use remaining space for optional authorized retrieval with provenance.
5. Recount the fully serialized request. Drop optional context first if over budget, then oldest complete turns. Fail if the required core still cannot fit. Record token counts and omission reasons without logging content.

## Later compaction

Start with deterministic selection. Introduce summaries only when long conversations justify them. Record the covered message IDs, branch endpoint, Bot revision, summarizer version and source revisions. A summary can replace only a contiguous prefix on the selected path. Never include both a summary and its covered text. Invalidate it when a dependency changes, disappears or loses permission.

A summary is derived user data. Apply the same deletion and access rules as the underlying content. A remote summarization request needs the same disclosure as other remote model traffic. Keep original messages available for inspection.
