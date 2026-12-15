# 0004 — Preserve answer versions with parent links

**Adopted · D1.** See the [branch tests](../../apps/desktop/internal/chat/branch_test.go).

## Context

Changing models can produce several answers to the same question. Users need to compare them, continue from one answer and reopen that choice after restart. A timestamp or display position cannot identify the history that a follow-up should use.

## Decision

Store an immutable parent link on each message and a selected endpoint on the conversation. Keep content versions separate. A regeneration creates a new run from the original input. A follow-up attaches to the selected answer. The [context builder](../context.md) works from one path. Keep tool exchanges bound to that path when restoring sources.

## Alternatives and consequences

A flat timeline simplifies rendering but makes selection ambiguous. Copying an entire conversation for each retry duplicates history, references and deletion work. Parent links preserve shared history at the cost of validating ancestry and handling concurrent selection changes.

The [conversation contract](../conversations.md) defines stale selection behavior. Test branching, edit, restart and context isolation before allowing users to change models.

## Revisit when

Reassess the tree if collaborative editing requires merging divergent messages or if measured traversal costs justify a cached path. Keep history reconstruction deterministic across migrations.
