# 0009 · Bounded parallel execution

**Adopted**

A user can ask several Bots for independent evidence, compare answers, or run
a reviewed plan. Long requests should be able to overlap without losing the
relationship between a decision, the authorized input and its outcome.

## Decision

Keep a single active root per conversation. Store runs, links, ordered events
and individual call manifests in the existing profile. The Bun worker selects
tool groups, plan dependencies, model routes and synthesis instructions. The Go
host validates each selection and owns credentials, capacity, cancellation and
durable writes. A single owner drives each worker pipe and each event sequence.

Acquire global, provider and model capacity together just before dispatch.
Release it when the provider stream ends. Waiting for an approval, a dependent
step, or another Bot holds no capacity. Share any explicit token budget across
a root and its descendants. Charge the reservation when usage is unknown.

Approve individual disclosures before dispatch. Independent reads and approved
handoffs may overlap. Keep unknown tools, writes and extensions sequential.
Collect results in request order. Isolate failures, skip dependent work, and
never replay an uncertain operation after a crash. Interrupted runs and calls
are reconciled by existing startup recovery.

Multi-model requests require an explicit choice of recipients. Their input
is limited to the submitted task, approved plan and declared dependencies.
Synthesis is a separate, disclosed transfer to the selected model. Model
selection stays within the user's list. Normal single-model chat stays the
default.

## Alternatives and consequences

A global lock around the entire run can deadlock a parent waiting for a child.
Unbounded fan-out can exhaust quotas and create duplicate side effects. Bounded
waves can leave capacity idle behind slow dependencies. Revisit the design
if independently resumable distributed jobs or shared quotas across profiles
become necessary.
