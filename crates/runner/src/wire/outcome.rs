use serde::{Deserialize, Deserializer, Serialize};

use super::validation::{cursor, nullable_sha, optional_sha, present, valid_id};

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

pub(super) fn optional_merge_strategy<'de, D: serde::Deserializer<'de>>(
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

pub(super) fn restore_branch<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<String, D::Error> {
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
