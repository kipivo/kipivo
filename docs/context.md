# Building model context

**Context contract · D3.** The local transcript preserves history. [Bun](../packages/pi-worker/src/pi-policy.ts) chooses a bounded projection for each model call, including follow-ups after tools. The [Go host](../internal/agent/context.go) materializes the projection from authorized data. Selecting a smaller model changes the derived request without changing stored messages.

## Inputs

Use the accepted run's input message, Bot revision, selected model capabilities, settings, allowed tool definitions and authorized attachment or memory references. The [message tree](conversations.md) determines ancestry. A run keeps its original path even when another view browses history. Recheck permissions and data availability before each outbound request.

The desktop reads the model and [run capabilities](../internal/agent/run_capabilities.go) in one local `run.capabilities` query. It sends the Bot and model IDs and optional schedule zone. The draft stays in the composer. The reply describes a new plain chat message. Search and page reads reflect the registered tools and the Bot's interactive grants. Delegation requires a partner and explicit review for each task. The desktop shows any one-turn choice separately. Go checks permissions again before dispatch.

The host narrows proposal availability when it resolves the actual message. A scheduling proposal needs a valid timezone. A memory proposal needs a client that can review it and works without a timezone. Edits, regeneration, skill invocations, explicit addresses, delegated runs and scheduled work cannot offer these chat proposals.

## Budget

Calculate a capacity in the selected model's token units.

```text
input capacity = context window - reserved output - safety margin
history budget = input capacity - required request content
```

An explicit model limit sets the local output reserve. Automatic mode reserves one eighth of the window, up to 4,096 tokens. This keeps space for an answer while selecting input. An ordinary automatic request omits the output cap. Summaries, intent classification and plan suggestions keep their own bounded allowances.

Include serialization overhead, instructions, tool schemas, the current user input and any required in-progress tool exchange in required content. Reserve reasoning tokens according to the adapter's accounting rules. Avoid counting a reservation twice. Use the adapter's tokenizer or a documented conservative estimate with margin. If no defensible limit is available, ask for a model configuration before sending.

Preview and dispatch use the same policy. The worker asks Go to measure proposed selections and returns source indices, byte limits and turn boundaries. Go verifies each selection, keeps the current turn intact and checks the final budget again before provider dispatch. A preview can propose compaction without sending a model request or writing a summary. The OpenAI-compatible adapter counts text locally with [tiktoken-go/tokenizer](https://github.com/tiktoken-go/tokenizer) using embedded `o200k_base` or `cl100k_base` vocabularies for recognized model families. You can override the counter per provider and model in **模型能力**. Other model IDs default to a UTF-8 byte estimate, with extra allowance for digit-heavy IDs. Cached counts use an encoding and content digest, with at most 8,192 keys per adapter. Framing costs remain approximate even with a matching vocabulary.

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
4. Count the rendered plan, managed file excerpts and whole memory notes against the remaining input. Shorten a large plan to its goal and current or first unfinished step, then just its goal. If even the goal cannot fit, flag its omission. Preview shows the actual view, excluded notes and trimmed or excluded files.
5. Add the longest fitting suffix of complete preceding turns. Present retained turns in chronological order. On a tool follow-up, remove older turns as needed. If mandatory content still does not fit, drop optional files and notes and retry shorter plan views. Count the final request again before dispatch.

The builder trims only at user-message boundaries. It keeps an explicitly selected user endpoint even if there is no answer. For an unpaired question, [request history](../internal/agent/context.go) checks for a failed, blocked, cancelled or interrupted attempt without an assistant message. Preview, summaries and later requests skip such questions. Explicitly retrying a question still pins it as the current input. Once a retry succeeds, the selected completed pair is eligible again.

The builder excludes exchanges with pending, failed, cancelled or interrupted answers. The host marks a provider-truncated or filtered response as failed. The partial text remains visible in its original conversation and cannot be delivered as a completed Bot reply. The full transcript stays in SQLite.

Tool results can grow beyond the space left by the first request. Before each follow-up the builder recalculates the budget and removes the oldest eligible history as needed. The current question, tool calls and corresponding results stay together. If those alone exceed the budget, the run stops with `CONTEXT_OVERFLOW` without resending a tool call.

## Automatic compaction

The worker first fits the full original branch. The [host](../internal/agent/summary.go) verifies summary provenance, executes any approved model request and persists a usable result. If eligible history already fits, it uses the originals even when an older summary exists. Otherwise it can replace an older prefix with a short summary. It skips the offline fixture, histories with fewer than six eligible messages and input capacities under 512 tokens. The required content must fit on its own.

The planner reserves up to a third of input capacity (at most 4,096 tokens) for the summary and room to grow. The prefix ends at a completed assistant response. The latest input and recent turns stay verbatim. The summary is untrusted data in a removable user/assistant pair. A tool follow-up can drop this pair before removing recent turns. No synthetic turn enters the message tree.

**Model traffic and costs.** Preview runs locally and shows the raw, summarized and omitted counts. A pending estimate includes the reserved space. [Intent recognition](adr/0025-scheduling-in-chat.md#limit-the-model-to-a-proposal) with a tool-capable chat model adds the proposal schema to the initial turn's measured input. Text-only chat can use a separate routing request. Independently, summarization can make one extra billable request to the selected model, with a 20-second deadline and at most 2,048 output tokens, subject to the model limit and remaining window. That request contains only prior notes and the next eligible original messages as JSON, with no tools, Bot instructions, memory, attachment expansion, local edits or current draft. The run records reported usage separately at step zero. The desktop includes it in the total.

**Reuse and deletion.** SQLite stores one replaceable summary per conversation in the current profile. The ending message and its parent chain identify the sources. A SHA-256 fingerprint checks the ordered eligible message IDs, parent IDs, roles and original text. Reuse requires the same Bot and revision, provider, model, summarizer version and prefix on the selected branch. Extending a branch can reuse the shared prefix. The planner rechecks the current window on every turn. Deleting the conversation or source endpoint cascades to the summary. Provider removal and changes to the endpoint or credential reference clear its cached summaries.

**Failure handling.** The planner keeps the original bounded suffix as a fallback. It rejects invalid, empty, truncated, over-budget or tool-producing summaries. Cancelling the run also cancels summarization. If the intervening messages are too large to summarize or generation fails, the worker can keep an existing verified prefix alongside the full recent suffix. It uses the prefix only when both fit, marks the gap explicitly and never retries the model automatically. The call snapshot records the actual coverage, which can differ from a pending preview. A summary can lose details. Consult the original transcript for exact wording.

## Goals, plans and long-term memory

Each profile stores its own plans in SQLite. The closest saved ancestor on the selected path supplies the goal and ordered checklist for a run. A plan saved in an empty conversation applies from the root. Clearing a plan on a branch shadows any inherited plan. Saving checks both the conversation selection revision and the previous plan revision. SQLite schema 16 appends a revision keyed by conversation, anchor and revision, with a link to its parent. The migration preserves the last known version at each anchor. Versions previously overwritten by schema 15 cannot be reconstructed. Loading an older plan creates a draft and saving appends another revision. Step IDs survive edits and completion updates. At most one unfinished step may be in progress. Plan metadata grants no permissions.

**用模型整理** is an explicit, potentially billable request. The planner sees the saved goal and steps plus excerpts from at most 12 recent completed interactive turns. It has no tools and cannot save progress. Review the draft, edit the steps and use **保存计划**. The model can make mistakes about completion.

Local rules recognize reminders and durable preferences such as “请记住” and “I prefer”. The planning request can also suggest verbatim excerpts from user messages. Go checks the selected path, source text, completion, prior reviews and common credential markers. A suggestion requires confirmation before it enters the Bot's memory. Avoid including secrets in chat. Dismissing or accepting a source suppresses repeat suggestions. Scheduled and delegated inputs are excluded.

In an eligible interactive chat, Pi can also call [`propose_memory`](../packages/pi-worker/src/pi-policy.ts) once, including after a search. The model quotes a contiguous part of the current user's message. Go validates the original arguments and keeps the suggestion outside the tool executor. The schema counts toward the input budget. A response containing both a nonblank answer and only this proposal finishes immediately. A proposal without an answer gets a short acknowledgement and a normal, potentially billable follow-up. Executable tools in the same response retain their usual approval and follow-up flow.

The [host](../internal/agent/memory_proposal.go) exposes the same suggestion below the completed answer and in **目标与计划**. Both views use one review decision per source message. The handle is valid for 15 minutes in the same workspace process, Bot, run and selected branch revision. Changing the branch or restarting the owner invalidates it. Independent local suggestions remain available in the plan panel.

Confirmed notes belong to the Bot. They remain available in its other conversations after the original conversation is deleted. A user can explicitly replace a note during review or correct it in Bot settings. The transaction removes the old row and inserts a fresh ID with the replaced ID and, for reviewed notes, the source message ID. Failed replacements leave the original note and candidate available. The builder selects recent whole notes within the token allowance and presents them chronologically. Deleting a note removes it from future memory selection. Existing transcript text, summaries of that text and data already sent to a provider are unaffected.

After approval, Go rechecks the Bot revision and immutable memory and attachment IDs before dispatching a tool. Go checks those references again in the same transaction that records a model call. Even if a follow-up drops optional excerpts, earlier tool results may depend on them. A source removed before registration stops that run with `CONTEXT_CHANGED`. No tool is automatically replayed. Network I/O happens after commit.

## Model calls and context snapshots

A run can have several calls. Chat, tool follow-ups, summary generation and delegated responses have separate client request IDs. A delegated response is recorded in the recipient's conversation. Intent classification and plan suggestions are recorded against the current conversation without creating chat messages. Local preview is free of provider calls.

A page contains up to 25 headers ordered by insertion, with the last call ID as a cursor. The desktop requests individual snapshots and plan versions within the selected conversation. A call only owns the assistant message parts it actually appended. The final reply belongs to the run. Older records without part locations retain that run-level reference.

SQLite records the start before dispatch, then updates status, elapsed time and reported token counts. Unfinished calls become interrupted when the exclusive profile reopens. The OpenAI-compatible adapter can capture the response header `X-Request-Id`, streamed completion `id` and optional `conversation_id`. These optional correlation fields do not control history or branch selection. A missing field stays empty.

The snapshot describes the request after trimming. A zero `maxOutput` means the provider chose the limit. A positive value records the actual request cap after budget allocation. Provider-reported output counts are stored separately. It identifies original message IDs, the summary prefix and gap count, Bot and plan revisions, memory and attachment references, enabled tools, tool result IDs and budget. A summary call records its previous prefix and the additional original messages being compressed. Follow-ups recompute this manifest when a tool result displaces earlier turns. The snapshot contains no message bodies, file text, system prompts, tool arguments or credentials. It does not preserve deleted material for replay. Deleting the conversation cascades to its calls, branch plans and suggestion decisions.
