// Package host coordinates desktop state, permissions and execution.
// A desktop session supplies request IDs and observes host revisions.
//
//   - account_*.go: device login, session verification, and per-issuer credential store
//   - acp_*.go: external ACP v1 connection, permissions, files, and sandboxed commands
//   - changes_*.go: working-copy inspection, diff previews, and patch approval/apply
//   - history_*.go: opt-in local chat history, project library, and locked store
//   - host*.go: Host coordinator, workspace locking, and system tray status snapshot
//   - platform_*.go: OS-specific path identity, process control, and file permissions
//   - runtime*.go: bundled helper paths and private profile storage helpers
//   - settings_*.go: local settings.json, portable cloud sync, source edits, and data privacy
//   - routine*.go: routine approval and dispatch using internal/schedule calendar rules
//   - source_*.go, sources.go, tools.go: Rust model sessions, Codex/Pi CLI drivers, and native tools
//   - task_*.go, tasks.go: detached background task queue, store, worker, and service
//   - terminal*.go: shell policy, native consent, and approved launches through internal/terminal
//   - turn_*.go: foreground turn orchestration, run IDs, cancellation, and streamed events
//   - workspace_*.go: project identity, revisions, conversations, and source grants
package host
