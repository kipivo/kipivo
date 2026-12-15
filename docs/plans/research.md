# Phase 2 · Web research with scoped consent

[Roadmap](../../ROADMAP.md#research) · [Controls](../interactions.md#research-and-approvals) · [T1–T7](../verification.md#phase-2--tools) · [E13–E16](../e2e/research.md)

**Live integration target.** [The baseline](../archive/0.1.0.md#observed-gaps) exercises the tool loop with fixtures. A single answer can use two searches and three public page reads after one explicit turn decision. The user can inspect every call and follow a citation back to its source. Reuse the [phase 1 run manager](local-chat.md#13-own-the-run-in-go), default Bot and selected branch.

## 2.1 Assemble proposals before dispatch

Add a typed registry and deterministic tools before any network adapter. The provider emits fragments tagged by call ID. Reserve each call's position on first appearance. Wait for complete arguments before showing an actionable prompt. Validate the capability, destination, argument schema and remaining budget in Go.

Persist a stable call ID, proposal digest and initial position. A duplicate fragment cannot create another row or a second invocation. When arguments change after a proposal is sealed, require a new proposal and evaluation. A malformed or unsupported operation ends without reaching the adapter.

**Evidence** — T3, T4 and T7. Interleave calls, complete arguments in the opposite order and verify both the visible order and the adapter ledger.

## 2.2 Resolve consent at the point of use

Implement [grant matching](../permissions.md#grant-identity) in Go. Display Ask mode initially. Expose only implemented modes, state the data sent outside the device and present decisions inline. Separate the search and page-read settings for the default Bot. Keep scheduled permissions isolated.

| Choice with no other grant                     | Next identical search in this run | First page read in this run | Search in a new turn  |
| ---------------------------------------------- | --------------------------------- | --------------------------- | --------------------- |
| Allow once for the first search                | Ask again                         | Ask                         | Ask                   |
| Allow search for this turn                     | Proceed within scope              | Ask                         | Ask                   |
| Allow search and public reads for this turn    | Proceed within scope              | Proceed within scope        | Ask                   |
| Save automatic interactive search for this Bot | Proceed within scope              | Ask                         | Proceed until revoked |

Every cell assumes interactive Ask mode, a permitted destination and a valid request. A hard restriction always wins. A regeneration creates a new run. Recheck the latest policy before dispatch even when the model and conversation settings are frozen.

**Evidence** — T1, T2 and T6. In [E13](../e2e/research.md#e13-one-research-turn) expect one decision for five calls. [E14](../e2e/research.md#e14-single-call-consent) and [E15](../e2e/research.md#e15-revoking-a-bot-grant) must both stop the second search pending a new decision.

## 2.3 Bound tool effects

Keep the network transport behind the [web adapter rules](../permissions.md#tool-adapter-requirements). Choose finite step, elapsed-time, response-size and redirect limits before enabling network traffic. Exercise each limit with a fixture below, at and beyond its boundary. Record the chosen values with the test run.

- Persist dispatch intent before handing off to a tool. A confirmed result is linked to the original call. If the process stops before recording the outcome, flag uncertainty and suppress automatic replay.
- Give the next model request a bounded call and result pair. Recompute the [context budget](../context.md#selection-order). Keep denied operations paired with their reason. Page content cannot grant authority.
- Stop accepting new work when a limit or cancellation wins. Preserve usable partial text and identify any uncertain effects. Count actual invocations independently of UI updates.

**Evidence** — T4, T5 and T7. Use a controlled transport for [E16](../e2e/research.md#e16-tool-order-and-sources). A blocked destination must see zero requests.

## 2.4 Show the timeline and sources

Update each row in place as its decision or result arrives. Keep Stop reachable, preserve the reader's scroll position and retain a pending deadline across view reloads. A result can expose a source title and validated destination. Opening the external browser requires an explicit action.

Use the selected answer's run ID, tool call ID and source ID to resolve citations. Restart, switch versions and inspect the same source. Another answer's result cannot supply the link. Keep scripts and asset lists out of the default view.

**Evidence** — T3 and E13–E16 on the native and packaged surfaces. Defer named Bot isolation to phase 3 and real scheduled execution to phase 4. The policy tests for mismatched triggers apply now.
