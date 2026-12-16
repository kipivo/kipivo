# 0003 — Run ownership and replaceable execution

**Adopted.** [ADR 0008](0008-pi-and-daemon.md) updates the engine and background process choice. See the [run manager](../../internal/agent/runner.go). See [runtime](../runtime.md) and [permissions](../permissions.md).

## Context

A user may change views, refresh, or approve multiple web calls while an answer streams. The app needs to distinguish leaving a view from stopping work. A separate engine could later offer broader model and tool support.

## Decision

A Go service owns the run, cancellation, persistence and policy. A view subscribes to typed MyGo events and replays committed events by sequence. Start with a Go engine and one streaming provider. Give the engine a cancellable context, a bounded request, an event sink and a controlled route to tool execution. Exactly one engine directs model iterations in a run.

## Alternatives and consequences

A single long bridge call simplifies the first demo but ties generation to a page context. A Pi worker could provide model and tool orchestration sooner while adding a second runtime, packaging and failure recovery. Starting in Go requires implementing and maintaining provider adapters and the loop.

If a Pi experiment becomes worthwhile, use an on-demand worker with a versioned message protocol. Keep database writes and grant checks in Go. Measure incremental package size, cold start, first response, cancellation, crash recovery and the provider code that can be removed. Reject an integration that can act independently of user permissions.

## Revisit when

Compare engines when provider compatibility or extensions dominate maintenance. Evaluate a daemon separately if schedules must run after full quit. First prove that restarting the new component cannot duplicate a model request or external operation.
