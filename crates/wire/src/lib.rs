#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};

pub const RUNNER_PROTOCOL_VERSION: u32 = 1;
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControllerInventory {
    pub pty_ids: Vec<String>,
}

fn dimension<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u16, D::Error> {
    let n = u16::deserialize(d)?;
    if (1..=4096).contains(&n) {
        Ok(n)
    } else {
        Err(serde::de::Error::custom("invalid PTY dimension"))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectKind {
    Git,
    Directory,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BotEnvironment {
    Local,
    Container,
    Remote,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutorMode {
    Api,
    Cli,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    Allow,
    Deny,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeStrategy {
    Ff,
    Squash,
    Rebase,
    KeepBranch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PtyOwner {
    Agent,
    Human,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum PtySignal {
    #[serde(rename = "SIGINT")]
    SigInt,
    #[serde(rename = "SIGTERM")]
    SigTerm,
    #[serde(rename = "SIGKILL")]
    SigKill,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunnerCapability {
    Worktree,
    Directory,
    Checks,
    Merge,
    Checkpoint,
    Pty,
    CliAdapter,
    BotSandbox,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReconcileExecutionState {
    Running,
    AwaitingApproval,
    Completed,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunnerExecutionOutcome {
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileWorkspace {
    pub execution_id: String,
    pub root_path: String,
    pub worktree_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_sha: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<BotEnvironment>,
    pub resume: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileEntry {
    pub execution_id: String,
    pub state: ReconcileExecutionState,
    pub last_spool_seq: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum CoreToRunnerMessage {
    #[serde(rename = "execution.start", rename_all = "camelCase")]
    ExecutionStart {
        execution_id: String,
        workspace_id: String,
        run_id: String,
        project_kind: ProjectKind,
        root_path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base_sha: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        environment: Option<BotEnvironment>,
        executor_mode: ExecutorMode,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command: Option<Vec<String>>,
    },
    #[serde(rename = "execution.release", rename_all = "camelCase")]
    ExecutionRelease { execution_id: String },
    #[serde(rename = "execution.cancel", rename_all = "camelCase")]
    ExecutionCancel {
        execution_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    #[serde(rename = "approval.resolved", rename_all = "camelCase")]
    ApprovalResolved {
        execution_id: String,
        approval_id: String,
        decision: ApprovalDecision,
        digest: String,
    },
    #[serde(rename = "tool.exec", rename_all = "camelCase")]
    ToolExec {
        execution_id: String,
        call_id: String,
        tool_name: String,
        arguments_json: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timeout_ms: Option<u64>,
    },
    #[serde(rename = "check.run", rename_all = "camelCase")]
    CheckRun {
        digest: String,
        execution_id: String,
        check_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base_sha: Option<String>,
    },
    #[serde(rename = "merge.execute", rename_all = "camelCase")]
    MergeExecute {
        digest: String,
        execution_id: String,
        strategy: MergeStrategy,
        expected_head_sha: String,
    },
    #[serde(rename = "checkpoint.restore", rename_all = "camelCase")]
    CheckpointRestore {
        restore_id: String,
        execution_id: String,
        checkpoint_id: String,
        commit_sha: String,
    },
    #[serde(rename = "pty.open", rename_all = "camelCase")]
    PtyOpen {
        pty_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        execution_id: Option<String>,
        owner: PtyOwner,
        cwd: String,
        #[serde(deserialize_with = "dimension")]
        cols: u16,
        #[serde(deserialize_with = "dimension")]
        rows: u16,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command: Option<Vec<String>>,
    },
    #[serde(rename = "pty.write", rename_all = "camelCase")]
    PtyWrite { pty_id: String, data_base64: String },
    #[serde(rename = "pty.resize", rename_all = "camelCase")]
    PtyResize {
        pty_id: String,
        #[serde(deserialize_with = "dimension")]
        cols: u16,
        #[serde(deserialize_with = "dimension")]
        rows: u16,
    },
    #[serde(rename = "pty.signal", rename_all = "camelCase")]
    PtySignal { pty_id: String, signal: PtySignal },
    #[serde(rename = "pty.snapshot.request", rename_all = "camelCase")]
    PtySnapshotRequest { pty_id: String },
    #[serde(rename = "pty.close", rename_all = "camelCase")]
    PtyClose { pty_id: String },
    #[serde(rename = "execution.reconcile", rename_all = "camelCase")]
    ExecutionReconcile {
        execution_ids: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        inventory: Option<ControllerInventory>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        workspaces: Vec<ReconcileWorkspace>,
    },
    #[serde(rename = "runner.shutdown", rename_all = "camelCase")]
    RunnerShutdown {
        reason: String,
        grace_period_ms: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum RunnerToCoreMessage {
    #[serde(rename = "runner.hello", rename_all = "camelCase")]
    RunnerHello {
        protocol_version: u32,
        min_supported_version: u32,
        runner_id: String,
        runner_version: String,
        max_concurrency: u16,
        capabilities: Vec<RunnerCapability>,
    },
    #[serde(rename = "execution.accepted", rename_all = "camelCase")]
    ExecutionAccepted {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base_sha: Option<String>,
        execution_id: String,
        worktree_path: String,
        accepted_at: String,
    },
    #[serde(rename = "execution.event", rename_all = "camelCase")]
    ExecutionEvent {
        execution_id: String,
        spool_seq: u64,
        at: String,
        kind: String,
        payload_json: String,
    },
    #[serde(rename = "checkpoint.created", rename_all = "camelCase")]
    CheckpointCreated {
        execution_id: String,
        call_id: String,
        commit_sha: String,
    },
    #[serde(rename = "checkpoint.restored", rename_all = "camelCase")]
    CheckpointRestored {
        execution_id: String,
        restore_id: String,
        checkpoint_id: String,
        ok: bool,
    },
    #[serde(rename = "tool.result", rename_all = "camelCase")]
    ToolResult {
        execution_id: String,
        call_id: String,
        ok: bool,
        output_json: String,
        duration_ms: u64,
    },
    #[serde(rename = "approval.requested", rename_all = "camelCase")]
    ApprovalRequested {
        execution_id: String,
        approval_id: String,
        action_kind: String,
        summary: String,
        digest: String,
    },
    #[serde(rename = "execution.completed", rename_all = "camelCase")]
    ExecutionCompleted {
        execution_id: String,
        outcome: RunnerExecutionOutcome,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        head_sha: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error_message: Option<String>,
        completed_at: String,
    },
    #[serde(rename = "execution.reconcile.result", rename_all = "camelCase")]
    ExecutionReconcileResult {
        entries: Vec<ReconcileEntry>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        active_check_ids: Option<Vec<String>>,
    },
    #[serde(rename = "pty.snapshot", rename_all = "camelCase")]
    PtySnapshot {
        pty_id: String,
        #[serde(deserialize_with = "dimension")]
        cols: u16,
        #[serde(deserialize_with = "dimension")]
        rows: u16,
        cursor_row: u16,
        cursor_col: u16,
        screen_text: String,
        seq: u64,
    },
    #[serde(rename = "pty.data", rename_all = "camelCase")]
    PtyData {
        pty_id: String,
        seq: u64,
        data_base64: String,
    },
    #[serde(rename = "pty.exited", rename_all = "camelCase")]
    PtyExited {
        pty_id: String,
        exit_code: Option<i32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signal: Option<PtySignal>,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(
    tag = "frame",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RunnerRequest {
    Request {
        request_id: String,
        message: CoreToRunnerMessage,
    },
    Confirm {
        seq: u64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "frame",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RunnerFrame {
    Received {
        request_id: String,
    },
    Event {
        seq: u64,
        message: RunnerToCoreMessage,
    },
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::path::PathBuf;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GoldenFixtures {
        protocol_version: u32,
        requests: Vec<serde_json::Value>,
        frames: Vec<serde_json::Value>,
        core_to_runner: Vec<Value>,
        invalid_core_to_runner: Vec<Value>,
        runner_to_core: Vec<Value>,
    }

    fn load_fixtures() -> GoldenFixtures {
        let fixture_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../packages/test-kit/fixtures/runner/messages.json");
        let raw = std::fs::read_to_string(&fixture_path)
            .unwrap_or_else(|err| panic!("failed to read {}: {err}", fixture_path.display()));
        serde_json::from_str(&raw).expect("valid golden fixtures json")
    }

    #[test]
    fn golden_fixtures_round_trip_identically() {
        let fixtures = load_fixtures();
        assert_eq!(fixtures.protocol_version, RUNNER_PROTOCOL_VERSION);
        assert!(!fixtures.core_to_runner.is_empty());
        assert!(!fixtures.runner_to_core.is_empty());

        for raw in fixtures.invalid_core_to_runner {
            assert!(serde_json::from_value::<CoreToRunnerMessage>(raw).is_err());
        }
        for raw in fixtures.requests {
            let msg: RunnerRequest = serde_json::from_value(raw.clone()).unwrap();
            assert_eq!(serde_json::to_value(msg).unwrap(), raw);
        }
        for raw in fixtures.frames {
            let msg: RunnerFrame = serde_json::from_value(raw.clone()).unwrap();
            assert_eq!(serde_json::to_value(msg).unwrap(), raw);
        }
        for raw_msg in &fixtures.core_to_runner {
            let parsed: CoreToRunnerMessage = serde_json::from_value(raw_msg.clone())
                .unwrap_or_else(|err| panic!("failed to parse coreToRunner {raw_msg}: {err}"));
            let serialized = serde_json::to_value(&parsed).expect("serialize coreToRunner");
            assert_eq!(
                &serialized, raw_msg,
                "round-trip mismatch for coreToRunner message"
            );
        }

        for raw_msg in &fixtures.runner_to_core {
            let parsed: RunnerToCoreMessage = serde_json::from_value(raw_msg.clone())
                .unwrap_or_else(|err| panic!("failed to parse runnerToCore {raw_msg}: {err}"));
            let serialized = serde_json::to_value(&parsed).expect("serialize runnerToCore");
            assert_eq!(
                &serialized, raw_msg,
                "round-trip mismatch for runnerToCore message"
            );
        }
    }
}
