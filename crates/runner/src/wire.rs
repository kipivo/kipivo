mod handshake;
mod interaction;
mod outcome;
mod validation;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use handshake::optional_profile;
pub use handshake::{
    Capabilities, Incompatibility, Progress, RunnerKind, Welcome, WelcomeAccepted,
    WelcomeIncompatible, valid_runner_labels,
};
pub(crate) use interaction::ApprovalReply;
pub use interaction::{
    ApprovalAnswer, ApprovalAnswers, ApprovalContext, ApprovalDecision, ApprovalKind,
    ApprovalOption, ApprovalQuestion, ApprovalTarget, ApprovalTargetKind, ExecutorFeatures,
    RunFlowMode,
};
use interaction::{
    approval_description, input_text, optional_answers, optional_content, optional_input,
    optional_questions,
};
pub(crate) use outcome::valid_changed_files;
pub use outcome::{
    CheckTiming, CheckpointError, ExecutionError, ExecutionTimings, Finished, MergeError,
    MergeStrategy, MergeTimings,
};
use outcome::{optional_merge_strategy, restore_branch};
use validation::{
    attachment_ids, cursor, id, nullable_sha, nullable_text, optional_enabled, optional_sha,
    optional_text, optional_uuid_v7, present, sha, text,
};
pub use validation::{valid_id, valid_sha};

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_ARTIFACT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    pub seq: u32,
    pub kind: String,
    pub payload: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactKind {
    Diff,
    Checks,
    Preview,
    RawLog,
    VisualPreview,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
pub enum RunnerMessage {
    #[serde(rename = "hello")]
    Hello {
        protocol_version: u32,
        runner_version: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kind: Option<RunnerKind>,
        capabilities: Capabilities,
        active_runs: Vec<Progress>,
    },
    #[serde(rename = "run.accepted")]
    Accepted {
        run_id: String,
        #[serde(deserialize_with = "nullable_text::<_, 200>")]
        branch: Option<String>,
        #[serde(deserialize_with = "nullable_sha")]
        base_sha: Option<String>,
    },
    #[serde(rename = "run.approval_request")]
    ApprovalRequest {
        #[serde(deserialize_with = "id")]
        run_id: String,
        #[serde(deserialize_with = "id")]
        request_id: String,
        kind: ApprovalKind,
        target: ApprovalTarget,
        #[serde(
            default,
            deserialize_with = "approval_description",
            skip_serializing_if = "Option::is_none"
        )]
        description: Option<String>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        context: Option<ApprovalContext>,
        #[serde(
            default,
            deserialize_with = "optional_content::<_, 0, 12000>",
            skip_serializing_if = "Option::is_none"
        )]
        patch_preview: Option<String>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        patch_truncated: Option<bool>,
        #[serde(
            default,
            deserialize_with = "optional_questions",
            skip_serializing_if = "Option::is_none"
        )]
        questions: Option<Vec<ApprovalQuestion>>,
        #[serde(
            default,
            deserialize_with = "optional_content::<_, 1, 16000>",
            skip_serializing_if = "Option::is_none"
        )]
        plan_markdown: Option<String>,
    },
    #[serde(rename = "run.input_received")]
    InputReceived {
        #[serde(deserialize_with = "id")]
        run_id: String,
        #[serde(deserialize_with = "id")]
        input_id: String,
    },
    #[serde(rename = "events")]
    Events { run_id: String, events: Vec<Event> },
    #[serde(rename = "artifact")]
    Artifact {
        run_id: String,
        kind: ArtifactKind,
        content: String,
        truncated: bool,
        #[serde(
            default,
            deserialize_with = "optional_uuid_v7",
            skip_serializing_if = "Option::is_none"
        )]
        file_id: Option<String>,
    },
    #[serde(rename = "run.finished")]
    Finished(Finished),
    #[serde(rename = "run.cancelled")]
    Cancelled { run_id: String },
    #[serde(rename = "merge.succeeded")]
    Merged {
        run_id: String,
        merged_sha: String,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        timings: Option<MergeTimings>,
    },
    #[serde(rename = "merge.conflict")]
    Conflict {
        run_id: String,
        error_code: MergeError,
    },
    #[serde(rename = "checkpoint.restored")]
    CheckpointRestored {
        #[serde(deserialize_with = "id")]
        run_id: String,
        #[serde(deserialize_with = "sha")]
        restored_sha: String,
        #[serde(deserialize_with = "restore_branch")]
        branch: String,
    },
    #[serde(rename = "checkpoint.failed")]
    CheckpointFailed {
        #[serde(deserialize_with = "id")]
        run_id: String,
        error_code: CheckpointError,
    },
    #[serde(rename = "ping")]
    Ping,
    #[serde(rename = "pong")]
    Pong,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
pub enum ServerMessage {
    #[serde(rename = "welcome")]
    Welcome(Welcome),
    #[serde(rename = "run.approval_decision")]
    ApprovalDecision {
        #[serde(deserialize_with = "id")]
        run_id: String,
        #[serde(deserialize_with = "id")]
        request_id: String,
        decision: ApprovalDecision,
        #[serde(
            default,
            deserialize_with = "optional_input",
            skip_serializing_if = "Option::is_none"
        )]
        note: Option<String>,
        #[serde(
            default,
            deserialize_with = "optional_answers",
            skip_serializing_if = "Option::is_none"
        )]
        answers: Option<ApprovalAnswers>,
    },
    #[serde(rename = "run.steer")]
    Steer {
        #[serde(deserialize_with = "id")]
        run_id: String,
        #[serde(deserialize_with = "id")]
        steer_id: String,
        #[serde(deserialize_with = "input_text")]
        message: String,
    },
    #[serde(rename = "run.queue")]
    Queue {
        #[serde(deserialize_with = "id")]
        run_id: String,
        #[serde(deserialize_with = "id")]
        queue_id: String,
        #[serde(deserialize_with = "input_text")]
        message: String,
    },
    #[serde(rename = "run.start")]
    Start {
        #[serde(deserialize_with = "id")]
        run_id: String,
        #[serde(deserialize_with = "id")]
        project_id: String,
        #[serde(deserialize_with = "text::<_, 32000>")]
        prompt: String,
        #[serde(
            default,
            deserialize_with = "optional_text::<_, 32000>",
            skip_serializing_if = "Option::is_none"
        )]
        feedback: Option<String>,
        #[serde(deserialize_with = "text::<_, 80>")]
        executor: String,
        #[serde(
            default,
            deserialize_with = "optional_text::<_, 200>",
            skip_serializing_if = "Option::is_none"
        )]
        model: Option<String>,
        #[serde(
            default,
            deserialize_with = "optional_text::<_, 200>",
            skip_serializing_if = "Option::is_none"
        )]
        base_ref: Option<String>,
        #[serde(
            default,
            deserialize_with = "optional_sha",
            skip_serializing_if = "Option::is_none"
        )]
        parent_head_sha: Option<String>,
        #[serde(
            default,
            deserialize_with = "attachment_ids",
            skip_serializing_if = "Option::is_none"
        )]
        attachment_ids: Option<Vec<String>>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        flow_mode: Option<RunFlowMode>,
        #[serde(
            default,
            deserialize_with = "optional_profile",
            skip_serializing_if = "Option::is_none"
        )]
        profile: Option<String>,
        #[serde(
            default,
            deserialize_with = "optional_enabled",
            skip_serializing_if = "Option::is_none"
        )]
        webhook_isolation: Option<bool>,
    },
    #[serde(rename = "run.cancel")]
    Cancel {
        #[serde(deserialize_with = "id")]
        run_id: String,
    },
    #[serde(rename = "run.cleanup")]
    Cleanup {
        #[serde(deserialize_with = "id")]
        run_id: String,
    },
    #[serde(rename = "run.merge")]
    Merge {
        #[serde(deserialize_with = "id")]
        run_id: String,
        #[serde(deserialize_with = "sha")]
        head_sha: String,
        #[serde(
            default,
            deserialize_with = "optional_merge_strategy",
            skip_serializing_if = "Option::is_none"
        )]
        strategy: Option<MergeStrategy>,
    },
    #[serde(rename = "run.restore_checkpoint")]
    RestoreCheckpoint {
        #[serde(deserialize_with = "id")]
        run_id: String,
        #[serde(deserialize_with = "sha")]
        target_sha: String,
    },
    #[serde(rename = "ack")]
    Ack {
        #[serde(deserialize_with = "id")]
        run_id: String,
        #[serde(deserialize_with = "cursor")]
        seq: u32,
    },
    #[serde(rename = "ping")]
    Ping,
    #[serde(rename = "pong")]
    Pong,
}
