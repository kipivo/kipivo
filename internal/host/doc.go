// Package host implements the desktop Go control plane as a single package
// organized by filename prefixes rather than subpackages:
//
//   - account_*.go: device login, session verification, and per-issuer credential store
//   - acp_*.go: external ACP v1 connection, permissions, files, and sandboxed commands
//   - changes_*.go: working-copy inspection, diff previews, and patch approval/apply
//   - history_*.go: opt-in local chat history, project library, and locked store
//   - host*.go: Host coordinator, workspace locking, and system tray status snapshot
//   - platform_*.go: OS-specific path identity, process control, and file permissions
//   - runtime*.go: bundled helper paths and private profile storage helpers
//   - settings_*.go: local settings.json, portable cloud sync, source edits, and data privacy
//   - source_*.go, sources.go, tools.go: built-in Pi worker, Codex/Pi CLI drivers, and native tools
//   - task_*.go, tasks.go: detached background task queue, store, worker, and service
//   - terminal_*.go: interactive PTY manager and platform transports
//   - turn_*.go: foreground turn orchestration, run IDs, cancellation, and streamed events
//   - workspace_*.go: project identity, revisions, conversations, and source grants
package host
