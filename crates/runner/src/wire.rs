mod interaction;

use std::collections::BTreeMap;

pub(crate) use interaction::ApprovalReply;
pub use interaction::{
    ApprovalAnswer, ApprovalAnswers, ApprovalContext, ApprovalOption, ApprovalQuestion,
    ExecutorFeatures, RunFlowMode,
};
use interaction::{
    input_text, optional_answers, optional_content, optional_input, optional_questions,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_ARTIFACT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Progress {
    #[serde(deserialize_with = "id")]
    pub run_id: String,
    #[serde(deserialize_with = "cursor")]
    pub last_acked_seq: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Capabilities {
    pub executors: Vec<String>,
    #[serde(
        default,
        deserialize_with = "optional_runner_labels",
        skip_serializing_if = "Option::is_none"
    )]
    pub labels: Option<Vec<String>>,
    pub max_concurrency: u32,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub cleanup_push: Option<bool>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub approval_requests: Option<bool>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub attachment_pull: Option<bool>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub checkpoints: Option<bool>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub merge_strategies: Option<bool>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub run_evidence: Option<bool>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub changed_files: Option<bool>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub interactive_prompts: Option<bool>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub run_steer: Option<bool>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub executor_features: Option<BTreeMap<String, ExecutorFeatures>>,
    #[serde(
        default,
        deserialize_with = "optional_profiles",
        skip_serializing_if = "Option::is_none"
    )]
    pub executor_profiles: Option<BTreeMap<String, Vec<String>>>,
    #[serde(
        default,
        deserialize_with = "optional_isolated_executors",
        skip_serializing_if = "Option::is_none"
    )]
    pub webhook_isolation: Option<Vec<String>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    pub seq: u32,
    pub kind: String,
    pub payload: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Welcome {
    Accepted(WelcomeAccepted),
    Incompatible(WelcomeIncompatible),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WelcomeAccepted {
    #[serde(deserialize_with = "literal_bool::<_, true>")]
    pub ok: bool,
    #[serde(deserialize_with = "version")]
    pub protocol_version: u32,
    pub resume: Vec<Progress>,
    #[serde(deserialize_with = "cleanup_ids")]
    pub cleanup_run_ids: Vec<String>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub interactive_prompts: Option<bool>,

    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub approval_requests: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WelcomeIncompatible {
    #[serde(deserialize_with = "literal_bool::<_, false>")]
    pub ok: bool,
    #[serde(deserialize_with = "version")]
    pub protocol_version: u32,
    pub error_code: Incompatibility,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Incompatibility {
    ProtocolIncompatible,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunnerKind {
    Local,
    Sandbox,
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

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case", deny_unknown_fields)]
pub enum Finished {
    Ok {
        run_id: String,
        #[serde(deserialize_with = "nullable_sha")]
        head_sha: Option<String>,
        summary: String,
        #[serde(
            default,
            deserialize_with = "optional_sha",
            skip_serializing_if = "Option::is_none"
        )]
        checkpoint_sha: Option<String>,
        #[serde(
            default,
            deserialize_with = "optional_changed_files",
            skip_serializing_if = "Option::is_none"
        )]
        changed_files: Option<Vec<String>>,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        timings: Option<ExecutionTimings>,
    },
    Error {
        run_id: String,
        head_sha: Option<String>,
        summary: String,
        error_code: ExecutionError,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        timings: Option<ExecutionTimings>,
    },
}

pub(crate) fn valid_changed_files(paths: &[String]) -> bool {
    let mut seen = std::collections::HashSet::new();
    paths.len() <= 2048
        && paths.iter().map(String::len).sum::<usize>() <= 262_144
        && paths.iter().all(|path| {
            !path.is_empty()
                && path.encode_utf16().count() <= 4096
                && !matches!(path.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic())
                && !path.chars().any(|c| (c as u32) < 32 || c == '\\')
                && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
                && seen.insert(path)
        })
}

fn optional_changed_files<'de, D: Deserializer<'de>>(
    input: D,
) -> Result<Option<Vec<String>>, D::Error> {
    let paths = Vec::<String>::deserialize(input)?;
    if valid_changed_files(&paths) {
        Ok(Some(paths))
    } else {
        Err(serde::de::Error::custom("invalid changed files"))
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutionTimings {
    #[serde(
        default,
        deserialize_with = "optional_duration",
        skip_serializing_if = "Option::is_none"
    )]
    pub worktree_ms: Option<u32>,
    #[serde(
        default,
        deserialize_with = "optional_duration",
        skip_serializing_if = "Option::is_none"
    )]
    pub executor_ms: Option<u32>,
    #[serde(
        default,
        deserialize_with = "check_timings",
        skip_serializing_if = "Option::is_none"
    )]
    pub checks: Option<Vec<CheckTiming>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckTiming {
    #[serde(deserialize_with = "timing_name")]
    pub name: String,
    #[serde(deserialize_with = "cursor")]
    pub duration_ms: u32,
    pub ok: bool,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MergeTimings {
    #[serde(deserialize_with = "cursor")]
    pub merge_ms: u32,
}

fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

fn optional_duration<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<u32>, D::Error> {
    cursor(deserializer).map(Some)
}

fn check_timings<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<CheckTiming>>, D::Error> {
    let checks = Vec::<CheckTiming>::deserialize(deserializer)?;
    if checks.len() <= 32 {
        Ok(Some(checks))
    } else {
        Err(serde::de::Error::custom("too many check timings"))
    }
}

fn timing_name<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let name = String::deserialize(deserializer)?;
    if !name.is_empty() && !name.contains('\0') && name.encode_utf16().count() <= 200 {
        Ok(name)
    } else {
        Err(serde::de::Error::custom("invalid check timing name"))
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalKind {
    ShellCommand,
    ExternalAction,
    AgentQuestion,
    PlanReview,
}

impl ApprovalKind {
    pub(crate) fn requires_answer(self) -> bool {
        matches!(self, Self::AgentQuestion | Self::PlanReview)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApprovalTarget {
    pub kind: ApprovalTargetKind,
    #[serde(deserialize_with = "approval_target")]
    pub value: String,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalTargetKind {
    Tool,
    Command,
    Domain,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    Approve,
    Reject,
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

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionError {
    ExecutorFailed,
    Timeout,
    RunnerLost,
    BindingInvalid,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeStrategy {
    #[default]
    Squash,
    Rebase,
    Merge,
}

fn optional_merge_strategy<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<MergeStrategy>, D::Error> {
    MergeStrategy::deserialize(deserializer).map(Some)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeError {
    MergeConflict,
    CheckoutDirty,
    NotOnDefaultBranch,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckpointError {
    CheckpointInvalid,
    CheckpointFailed,
}

fn restore_branch<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = String::deserialize(deserializer)?;
    if value
        .strip_prefix("kipivo/restore/")
        .and_then(|part| part.rsplit_once('-'))
        .is_some_and(|(run, suffix)| {
            valid_id(run)
                && suffix.len() == 12
                && suffix
                    .bytes()
                    .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        })
    {
        Ok(value)
    } else {
        Err(serde::de::Error::custom("invalid checkpoint branch"))
    }
}

pub fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|uuid| {
        uuid.get_version_num() == 7
            && uuid.get_variant() == uuid::Variant::RFC4122
            && uuid.hyphenated().to_string().eq_ignore_ascii_case(id)
    })
}

pub fn valid_sha(sha: &str) -> bool {
    matches!(sha.len(), 40 | 64)
        && sha
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn id<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = String::deserialize(deserializer)?;
    if valid_id(&value) {
        Ok(value)
    } else {
        Err(serde::de::Error::custom("expected a UUIDv7"))
    }
}

fn optional_uuid_v7<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    id(deserializer).map(Some)
}

fn cleanup_ids<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    let values = Vec::<String>::deserialize(deserializer)?;
    if values.iter().all(|id| valid_id(id)) {
        Ok(values)
    } else {
        Err(serde::de::Error::custom("expected UUIDv7 values"))
    }
}

fn attachment_ids<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<String>>, D::Error> {
    let values = cleanup_ids(deserializer)?;
    let unique: std::collections::HashSet<_> =
        values.iter().map(|id| id.to_ascii_lowercase()).collect();
    if values.len() <= 16 && unique.len() == values.len() {
        Ok(Some(values))
    } else {
        Err(serde::de::Error::custom(
            "expected at most 16 distinct attachment IDs",
        ))
    }
}

fn cursor<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    let value = u32::deserialize(deserializer)?;
    if value <= i32::MAX as u32 {
        Ok(value)
    } else {
        Err(serde::de::Error::custom(
            "event cursor exceeds the supported range",
        ))
    }
}

fn version<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    let value = u32::deserialize(deserializer)?;
    if value == PROTOCOL_VERSION {
        Ok(value)
    } else {
        Err(serde::de::Error::custom(
            "unsupported runner protocol version",
        ))
    }
}

fn literal_bool<'de, D: serde::Deserializer<'de>, const EXPECTED: bool>(
    deserializer: D,
) -> Result<bool, D::Error> {
    let value = bool::deserialize(deserializer)?;
    if value == EXPECTED {
        Ok(value)
    } else {
        Err(serde::de::Error::custom("unexpected boolean value"))
    }
}

fn optional_enabled<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<bool>, D::Error> {
    literal_bool::<D, true>(deserializer).map(Some)
}

fn sha<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = String::deserialize(deserializer)?;
    if valid_sha(&value) {
        Ok(value)
    } else {
        Err(serde::de::Error::custom("expected a Git commit SHA"))
    }
}

fn optional_sha<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    sha(deserializer).map(Some)
}

fn nullable_sha<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    match Option::<String>::deserialize(deserializer)? {
        None => Ok(None),
        Some(value) if valid_sha(&value) => Ok(Some(value)),
        Some(_) => Err(serde::de::Error::custom(
            "expected a Git commit SHA or null",
        )),
    }
}

fn nullable_text<'de, D: serde::Deserializer<'de>, const MAX: usize>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    match Option::<String>::deserialize(deserializer)? {
        None => Ok(None),
        Some(value) => {
            let trimmed = value.trim();
            if !trimmed.is_empty() && trimmed.encode_utf16().count() <= MAX {
                Ok(Some(trimmed.to_owned()))
            } else {
                Err(serde::de::Error::custom("invalid string length"))
            }
        }
    }
}

fn text<'de, D: serde::Deserializer<'de>, const MAX: usize>(
    deserializer: D,
) -> Result<String, D::Error> {
    let text = String::deserialize(deserializer)?;
    let text = text.trim();
    if !text.is_empty() && text.encode_utf16().count() <= MAX {
        Ok(text.to_owned())
    } else {
        Err(serde::de::Error::custom("invalid string length"))
    }
}

fn optional_text<'de, D: serde::Deserializer<'de>, const MAX: usize>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    text::<D, MAX>(deserializer).map(Some)
}

fn approval_target<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = text::<D, 4096>(deserializer)?;
    if value.contains('\0') {
        Err(serde::de::Error::custom("invalid approval target"))
    } else {
        Ok(value)
    }
}

fn approval_description<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    let value = String::deserialize(deserializer)?;
    if value.encode_utf16().count() <= 4_096 && !value.contains('\0') {
        Ok(Some(value))
    } else {
        Err(serde::de::Error::custom("invalid approval description"))
    }
}

fn valid_profile(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn optional_profile<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let value = String::deserialize(d)?;
    if valid_profile(&value) {
        Ok(Some(value))
    } else {
        Err(serde::de::Error::custom("invalid account profile label"))
    }
}

fn optional_isolated_executors<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<String>>, D::Error> {
    let values = Vec::<String>::deserialize(d)?;
    if !values.is_empty()
        && values.len() <= 64
        && values.iter().all(|value| {
            value.trim() == value && !value.is_empty() && value.encode_utf16().count() <= 80
        })
    {
        Ok(Some(values))
    } else {
        Err(serde::de::Error::custom(
            "invalid isolated executor capability",
        ))
    }
}

pub fn valid_runner_labels(labels: &[String]) -> bool {
    labels.len() <= 32
        && labels.iter().all(|label| {
            let alphanumeric = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
            !label.is_empty()
                && label.len() <= 48
                && alphanumeric(label.as_bytes()[0])
                && label
                    .bytes()
                    .all(|c| alphanumeric(c) || c == b'-' || c == b'_')
        })
}

fn optional_runner_labels<'de, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<String>>, D::Error> {
    let labels = Vec::<String>::deserialize(d)?;
    if !valid_runner_labels(&labels) {
        return Err(serde::de::Error::custom("invalid runner labels"));
    }
    Ok(Some(labels))
}

fn optional_profiles<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<BTreeMap<String, Vec<String>>>, D::Error> {
    let profiles = BTreeMap::<String, Vec<String>>::deserialize(d)?;
    if profiles.iter().all(|(name, values)| {
        name.trim() == name
            && !name.is_empty()
            && name.encode_utf16().count() <= 80
            && values.len() <= 32
            && values.iter().all(|value| valid_profile(value))
    }) {
        Ok(Some(profiles))
    } else {
        Err(serde::de::Error::custom(
            "invalid executor profile capability",
        ))
    }
}
