# 0014 — Evaluate recorded runs against explicit baselines

**Proposed · 2026-12-16 · P1.** Depends on [Compare](0012-workspace-task-center.md#compare) and [usage definitions](0013-usage-and-budgets.md).

## Context

After changing a Bot instruction, model or Skill, a user wants to know whether a recurring report still contains all required sections and what changed in cost or latency. A successful run only establishes execution status. A shorter answer alone says little about quality.

## Proposed decision

Keep evaluation separate from run execution. Begin with versioned, deterministic local rules over authorized evidence. Support one run or a named set of comparable cases in one verified workspace. A user explicitly pins a baseline, can replace or clear it and can still inspect the underlying attempts.

- **Identify the comparison.** Bind the baseline to the workspace, case IDs and input versions, reference run IDs, rubric version and thresholds. Record relevant plan, Bot, model and Skill revisions where available. Show intentional changes as variables. Flag incompatible inputs, missing provenance or changed rubrics before computing a verdict.
- **Check the output.** Evaluate observable requirements such as a required section, structured output validity, required source references, failed calls or missing artifacts. Only read bodies through authorized readers. Store the rule ID, outcome and evidence reference. Keep full prompts and private excerpts out of diagnostics.
- **Compare like cases.** Show matched case counts, failures and exclusions. Compare completion, format checks, tool failures, measured tokens, available price estimates and elapsed time. Show sample size and per-case changes. With a zero baseline use an absolute difference. Incomplete evidence yields an unknown result for that metric.
- **Explain the verdict.** Apply the thresholds the user reviewed. Keep quality, reliability and efficiency findings separate. An improvement in cost cannot cancel a failed required check. Evaluation cannot change a run, approve a tool, select a branch or automatically trigger a retry.

For example, a daily brief can require a date, three sections and source references. If nine of ten outputs pass and the tenth is unavailable, show nine passes and one unknown. A new model using fewer tokens on those nine cases earns no claim about the missing case.

### New requests and extensions

Opening an evaluation or recomputing local rules sends zero requests. Generating a candidate on historical inputs is a new reviewed execution with its own identity, permissions and budget. Keep fixtures free of side effects. An optional model judge needs separate opt-in, exact excerpt and recipient review, a budget, a recorded judge and rubric version and its own call records. Its findings remain advisory.

Defer third-party evaluators and trace exporters until the [extension boundary](0012-workspace-task-center.md#deferred-scope) is reviewed. A baseline pins references only. Deletion or loss of access invalidates affected evidence. Publishing an independent copy requires [ADR 0015](0015-artifact-publication.md).

## Alternatives and consequences

Always rerunning requests risks duplicate charges and different external results. A single model-generated score hides missing evidence and introduces another disclosure. Local checks are repeatable and explainable but cannot judge all writing or research quality. Keep manual review available alongside the findings.

## Verification and revisit

Use the [replay tests](../../internal/agent/task_replay_test.go) for deterministic reuse and the [opt-in model suite](../../apps/cli/pi_tasks_test.go) for receipt consistency. Test a failing format rule, removed case, partial usage, revoked source, baseline replacement and a changed rubric. Viewing results must leave provider and tool counts unchanged. Revisit when users need cross-workspace benchmarks, external evaluators or release gates that can block execution.
