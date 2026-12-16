# Bot collaboration

A Bot can ask one or more partners in the same profile to work on parts of a conversation. The Bot that receives a task can delegate a smaller part to a different partner. Every handoff needs your confirmation.

## Send or quote a conversation

Start a message with the addresses, then a space and your task. Use **@ 发给** or **# 引用** to select a Bot or recent conversation. Typing `@` or `#` opens the same menus. Use the arrow keys and Enter or Tab to choose. The **ID** button in the conversation header copies the full conversation ID. Replace the example IDs below with the complete value.

Paste a full conversation ID into the composer to see its title, Bot and a short excerpt of the latest completed message on the selected branch. Choose **发送到此会话** to append a task, or **引用此会话** to share a read-only excerpt. You can switch modes or remove the ID without losing the rest of the draft. Explicit `@` and `#` prefixes select the matching mode.

The preview stays local. For a bare ID with a task, the composer first checks the wording locally. “总结” suggests quoting and “追问” suggests continuing the conversation. Negative or conflicting instructions leave both buttons unselected for you to decide. Explicit addresses and restored drafts need no model suggestion.

If local rules do not recognize a newly edited task, the composer waits for a 900 ms pause in typing. With a configured model and a valid, idle conversation that has text to quote, it sends only the task text to your selected model for classification. This may incur a charge. Tasks over 512 characters or containing another conversation ID stay local. The request excludes the leading addresses, preview, conversation history, attachments and Bot context. It has no tools and creates no conversation or run.

**模型建议** marks a suggested button. You can choose either action at any time. An uncertain answer, a timeout or an unavailable model leaves the choice to you. Selecting a mode updates the draft. Review the full handoff after pressing **发送**. An empty conversation can receive a task but has nothing to quote.

| Example                        | What happens after confirmation                                                               |
| ------------------------------ | --------------------------------------------------------------------------------------------- |
| `@资料员 核实日期`             | The selected Bot receives the task in a new conversation.                                     |
| `@conv_… 继续分析`             | Append to the specified conversation. The recipient uses its selected branch and attachments. |
| `#conv_… 总结要点`             | Give the current model a read-only excerpt of another conversation.                           |
| `@资料员 #conv_… 核实日期`     | Send the reviewed excerpt and task to that Bot.                                               |
| `@调研员 @审校员 分别给出意见` | Ask each Bot the same question with a separate review for each.                               |

Direct sends need no pairing or tool calling on the sender. The recipient uses its own Bot settings, falling back to the sender's model if no default is set. The app copies the final answer back to the original conversation without asking the originating model to reroute it. The task and answer become part of each conversation's history and can appear in later model requests. Use the link on an incoming task to return to its origin.

Only leading addresses count. Email addresses and mentions inside the body stay literal. Use the picker for names with spaces or duplicates. The picker inserts a stable Bot ID in those cases. One message can address up to four different destinations and quote one other conversation in the same account.

Each review shows the task, recipient and model. A quote includes up to the latest 12 completed user and assistant messages on the selected branch, limited to 12 KiB. Check the excerpt before approving. It excludes drafts, local edits, attachments, tool events and system instructions. The quote is used for that request only. The source stays unchanged. If a conversation is busy, wait for it to finish. A change to the target branch or quoted content invalidates a pending review.

## Let a Bot split the work

1. Open **Bot** settings. Give a research Bot the specialty “核实资料来源与日期” and a reviewer “检查证据和结论是否一致”. Save each Bot. The specialty is a short public description for partners. Keep private instructions in the instructions field.
2. Select your main Bot. Under **协作伙伴**, enable each partner. A pairing works in either direction. To let the researcher ask the reviewer for help, pair those two as well.
3. Start a chat with a model that supports tool calls. Choose **协作** in the composer, pick a partner or **邀请全部伙伴** for two to four partners, and edit the draft before sending. You can also ask in plain language.

   > 请让调研员核实资料来源和发布日期，让审校员找出缺少证据的结论。汇总两人的意见，列出仍需核实的事项。

4. The model decides which tasks to propose. Check each recipient, model and task. **确认委派** approves that single task. **拒绝** returns a denial to the model. If a task includes sensitive information, decline and ask for a narrower task.
5. **查看子任务** opens the new conversation. Use **前往子任务审批** if the partner needs a tool or another handoff. **返回委派对话** takes you back to the sender. A partner's final reply goes back to the sender's model for synthesis.

## What model-initiated handoffs share

- There are no initial pairings. Pairing adds the other Bot's name and specialty to the interactive model's tool catalog. Scheduled runs cannot delegate.
- Only the approved task text, up to 4,000 characters, becomes the first message in a new conversation. It may contain information the sender copied from its context. Review the full text. The app never automatically attaches the sender's transcript, files, memory or grants.
- The receiver uses its own instructions, memories, enabled tools and permissions, including its own automatic web settings. Its default model takes precedence. If unset, it uses the sending run's model. The receiving provider can therefore differ from the sending provider. A leading slash in a delegated task is literal text.
- The receiving conversation keeps the task and reply in the local profile. Only the final model turn, limited to 16 KiB with a truncation marker when needed, goes back as a tool result. The sender can quote it in its own reply. Pending task text stays in memory until the decision. Tool events record routing and status without copying the task or reply.

## Limits and recovery

Review every task in a batch separately. Once every decision has arrived or expired, approved handoffs can run [in parallel](parallel.md). A refusal leaves other approvals intact. Replies retain the proposed order. A single request can start up to four handoffs across two levels, for example A → B → C. A Bot cannot delegate back to an ancestor. Repeating the same task for the same recipient in a run tree is blocked after normalizing whitespace. A fresh user request has a new budget.

The run manager rechecks the active parent, pairing and receiving Bot revision in the transaction that creates the child and links both runs. Removing and restoring a pairing invalidates old proposals. Removing a pairing does not stop work already dispatched. Cancel the parent to stop its active descendants, or cancel a child to let the sender continue without its result. A denial, timeout, failure or cancellation never authorizes a retry.

SQLite migration 13 preserves existing Bots, adds an empty specialty and creates the profile-local pair and run-link tables. Removing a linked conversation removes the link. The other conversation keeps its own history.
