# Diagnostics and release measurements

**Proposed · D5.** Start with local, redacted measurements. The desktop has no implemented run telemetry. Uploading diagnostic data would require a separate product decision and user consent.

## Run measurements

| Measurement             | Definition                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Time to first text      | From accepted send to the first nonempty answer text received by the manager. Exclude tool events and metadata as first-text signals. |
| Total elapsed time      | From acceptance through the committed terminal state, including approval waits                                                        |
| Approval wait           | Sum the union of waiting intervals, counting overlapping prompts once                                                                 |
| Provider latency        | Per request, record dispatch to first text and dispatch to final outcome separately                                                   |
| Tool latency            | From permitted dispatch to outcome. Record approval time separately.                                                                  |
| Request and call counts | Count actual dispatches by unique request or call ID. Replayed UI events do not increment counters.                                   |
| Token usage             | Aggregate final input and output counts per provider request. Label estimates and incomplete totals.                                  |
| Outcome                 | Run status, stable error code when applicable, provider ID and model ID                                                               |

Measure elapsed durations with a monotonic clock within a process. Persist wall-clock timestamps for history. Record unavailable values as unknown. A stopped run with no text has no first-text measurement. A recovered run cannot reconstruct exact active time from a new process clock.

For example, a run accepted at 0 ms receives a tool proposal at 100 ms, waits from 150 to 450 ms, receives first answer text at 800 ms and completes at 1,200 ms. Show 800 ms to first text, 1,200 ms total and 300 ms waiting for approval. Reopening the answer leaves those numbers unchanged.

## Privacy and diagnostics

Use opaque IDs to correlate run, provider request, tool call and approval outcome. Keep diagnostic fields separate from user-visible content. Exclude prompts, answers, cookies, keys, tool arguments, full URLs, filenames, file contents and raw errors. Use synthetic markers to test redaction across logs, test reports and exported support data.

Keep the normal answer view compact. Place detailed measurements in an expandable view. Define retention and a deletion path before retaining diagnostic history. Generate a support export only on user request and allow review before sharing.

## Release measurements

The [December baseline](review-2026-12-14.md#verification-baseline) was measured on Apple Silicon using a locally signed build. Compare like-for-like builds on the same architecture, build mode and signing method. Record app and DMG sizes separately, toolchain versions and whether a new runtime or SDK is included.

For a proposed SQLite driver, provider SDK or Pi worker, measure size before and after the change. Measure launch to usable home on the same machine with the server stopped. Report sample count and median, keeping first launch separate from warm launches. For model comparisons use the same local fixture stream and report first-text and cancellation latency. Use the baseline for comparison. No release threshold has been chosen.
