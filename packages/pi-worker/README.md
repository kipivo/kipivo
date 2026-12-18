# `@kipivo/pi-worker`

This package is the bundled AgentRuntime for Kipivo. It owns the Pi loop, policy projections, bounded tool batching, resource selection, proposal schemas, protocol framing and the isolated QuickJS plugin adapter.

The worker receives bounded protocol frames from Go. It never receives provider credentials, profile database handles, unrestricted file paths or permission grants. Go remains the authority for admission, authorization, storage, cancellation and recovery.

`tools/build-pi.ts` compiles `src/pi-worker.ts` into the existing platform helper path. The worker stays disposable per run. Standby prewarming is an optional optimization owned by `internal/piworker` and never returns a worker that has seen conversation data to the standby pool.
