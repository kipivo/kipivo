# 0015 — Publish versioned artifacts and authorize each reuse

**Proposed · 2026-12-16 · P1.** Extends [conversation-owned results](0010-durable-plan-tasks.md). See [publication and scheduling](../plans/task-execution.md#phase-5--publish-and-schedule-work).

## Context

A user wants to keep an accepted report after deleting a conversation, send a selected excerpt to another Bot or use last week's approved report in a recurring plan. Saving a step for recovery currently gives it the lifetime and access rules of its source conversation.

## Proposed decision

Separate retaining a version from authorizing a recipient. The [existing reader](../../internal/agent/task_artifact.go) continues to serve conversation-owned step results and reports under their original checks. Add independent publication only after an explicit user action in the same verified workspace.

1. **Publish.** Show the exact saved version, its producer and the effect of source deletion. After confirmation, create an immutable account-local copy with its own ID, version, digest and creation time. Record the source conversation, task, producing run, step or report and version where available. Recheck scope, digest and source existence at publication. A concurrent deletion must never yield a half-written copy.
2. **Manage.** List published versions separately from execution history. Editing creates a new version. Deleting the source removes original artifacts and dependent views. A deliberately retained copy may survive. Preserve only the agreed provenance and mark an unavailable source without leaking its title or restoring its content.
3. **Authorize.** Bind a reference to the exact version and excerpt, intended Bot, provider and model, purpose, trigger and validity period. Show the disclosure before approval and revalidate at use. A new version or destination needs a new decision. A reference never grants the recipient access to neighboring messages, files or tools.
4. **Revoke.** Stop future retrieval and dispatch on revocation. Invalidate dependent caches and indexes, including stale previews. Deleting a published version also removes its stored body. Explain any already delivered copies and the limits of recall.

### Recurring plans

Keep each occurrence in its own task with an independent budget and reviewed plan version. Preserve the [scheduler's due identity](../../internal/scheduler/scheduler.go), missed-run policy, retry link and scheduled permission scope. A schedule retry, a continuation within one occurrence and the next due occurrence have different identities. Deduplicate each independently.

Reading an earlier result requires an explicit scheduled reference rule identifying the eligible source and version. Resolve and pin it before dispatch. If required evidence is missing or revoked, block that occurrence and show why. Do not silently fall back to another report. Keep current interactive grants and [scheduled permissions](../permissions.md) separate. Scheduled plan admission remains a separate implementation gate. This proposal grants no scheduled delegation or approval bypass.

## Alternatives and consequences

Pinning an original row would weaken conversation deletion. Automatically copying every result would expand retention and indexing without consent. Explicit publication costs storage and requires a visible deletion workflow, but gives users a predictable lifetime for each version.

## Verification and revisit

Verify reuse after the original conversation is deleted, deletion without publication, concurrent revocation, changed recipient, account switching and index invalidation. Run two consecutive test periods with distinct budgets. Confirm that the second can read only the approved first version, including after a missed tick or duplicate retry. Revisit before sharing across accounts, syncing published content or allowing a schedule to choose an unreviewed version.
