# Parallel tasks

Select a configured model and open **并行任务** above the current conversation.
Review the recipients and task before confirming. Running several models can
incur separate charges from each provider.

| Mode       | What gets sent                                                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 并行对比   | Two to four different provider and model pairs each receive the same task. Replies appear in selection order.                                                                   |
| 对比并综合 | After comparison the primary model receives the task and successful replies for one additional synthesis.                                                                       |
| 辅助检查   | The primary model answers. A second model independently suggests checks and risks using only the task.                                                                          |
| 自动选模   | A local rule chooses one of two selected models. Short translation, rewrite, extraction and summary requests go to the lightweight model. Other requests use the primary model. |
| 执行计划   | Each unfinished step gets the task, goal, step text and verified results from its declared predecessors in this task.                                                           |
| 常规对话   | Apply a shared token budget to the next ordinary send in this conversation, including tool follow-ups and handoffs. The composer keeps its normal approval flow.                |

The first five modes are text-only. They exclude conversation history, Bot
instructions, memories, attachments, skills and tools. The task and combined
reply become part of the current branch, which can enter future chat context.
Use the regular composer for [Bot addresses or conversation references](bot-collaboration.md).

## Plan dependencies

Save the goal and up to 16 steps in **目标与计划**. For example, give steps
1 and 2 independent questions and select both as dependencies of step 3.
Only earlier steps are eligible. Removing a step updates the remaining numbers.
Review the saved version again in **执行计划**. An outdated selection is rejected.

Up to four ready steps run together. Completed steps are skipped and contribute
no text. Include any essential prior facts in the task. With an optional
lightweight model, the same routing rule applies to steps without outstanding
dependencies. Steps that join results run on the primary model. A failed
prerequisite blocks its dependents. Independent steps can finish. Mark steps
complete yourself after reviewing the output.

## Find and inspect a task

Open **任务中心** to see active plans, work needing review and finished
reports across the current account. Filter by Bot, conversation, state
or creation date. **打开来源** opens the conversation. **查看轨迹**
keeps your current conversation and draft in place.

In the trace, check which steps could run together and which were blocked.
**来源记录** opens the attempt that produced a reused result. **对比执行**
compares two finished attempts, including failures. A removed step stays
visible on the earlier side. Reported usage and retained reservations
appear separately. Viewing either attempt makes no model requests.

## Resume an interrupted plan

Open **执行记录** in the original conversation. The saved count includes verified
results from previous attempts. A partial report can exist while steps are
missing. Inspect a step, its original model call or an earlier report without
moving the active branch. **回到原问题** deliberately selects the original input.

Choose **预览续跑** on the latest attempt. Check the models, direct dependencies,
remaining budget and maximum number of new requests. A call with an unknown
outcome may already have been billed. Confirm each possible repeat and each
stopped step. If all step results survived, **生成报告** assembles the answer
locally. The new answer is a sibling of earlier answers. A draft stays intact.

Only interactive text plans created with [durable tasks](task-execution.md)
can resume. Keep the original plan, Bot and provider settings. Deleting a
conversation removes its saved results. Ordinary chats, scheduled runs,
tools and Bot handoffs have no task continuation action.

## Replay an edited plan

In the original conversation, save the revised steps with the same goal.
Open **执行记录** and choose **按新版计划重放** on the latest attempt.
Review which steps will be reused, the recipients of dependent results and
the remaining budget. Choose **确认重放** to proceed. Saving or previewing
an edit makes no model calls. Confirming a replay can move the selection
to the original question until the new sibling answer is available.

If a recommendation uses both a cost estimate and a risk assessment,
editing just the assessment reruns it and the recommendation. The previous
report stays available. Use **预览续跑** if the revised attempt stops and
the plan has not changed again. A new question or goal needs a new task.
To bring back an earlier plan, return to the latest plan branch. In the
trace, open the earlier attempt and choose **恢复此版计划**. Review the
differences and save a new revision. The original results and all prior
charges stay in history. The restored plan waits for a separate replay
confirmation. See [ADR 0011](adr/0011-plan-replay.md).

## Limits and failure handling

- Open **工作区并发上限** and apply new limits for the current workspace session.
  Defaults are 8 concurrent requests overall, 4 per provider and 4 per model
  within a provider. Reducing a limit lets in-flight calls finish. Waiting
  for authorization or tools releases model capacity.
- The optional budget applies across all attempts of one plan task. Other modes
  apply it to one run. It reserves estimated input plus maximum output
  before each request. Within a parallel model batch, reservations follow selection
  or plan order before any model starts. Unused tokens become available to later
  batches, including synthesis. Cancelling before dispatch returns the reservation.
  If a reservation fails the request stays local. Actual
  provider usage replaces the reservation when known. Missing or estimated usage
  retains it. Estimates can differ from billing. Enter both dollar prices per
  million tokens to see approximate costs for reported usage.
- **停止此任务** cancels one active branch. Cancelling the root stops all active
  descendants. The provider may still bill requests already received.
  Inspect individual outcomes in the timeline and **调用记录**. Interrupted
  runs are marked on restart. They never resume automatically.
- Pi can group authorized web reads and skill file reads. Unknown tools,
  plugins and MCP calls run sequentially. Each proposed Bot disclosure requires
  a separate one-time decision. [ADR 0009](adr/0009-parallel-runs.md) describes
  the host checks.
