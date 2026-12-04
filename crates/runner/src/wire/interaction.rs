use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

use super::validation::{optional_enabled, present, text};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunFlowMode {
    #[default]
    Run,
    AnalyzeThenDo,
    WaitForGo,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExecutorFeatures {
    #[serde(deserialize_with = "flow_modes")]
    pub flow_modes: Vec<RunFlowMode>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub questions: Option<bool>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub steer: Option<bool>,
    #[serde(
        default,
        deserialize_with = "optional_enabled",
        skip_serializing_if = "Option::is_none"
    )]
    pub queue: Option<bool>,
}

impl Default for ExecutorFeatures {
    fn default() -> Self {
        Self {
            flow_modes: vec![RunFlowMode::Run],
            questions: None,
            steer: None,
            queue: None,
        }
    }
}

fn flow_modes<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<RunFlowMode>, D::Error> {
    let modes = Vec::deserialize(d)?;
    if (1..=3).contains(&modes.len()) {
        Ok(modes)
    } else {
        Err(serde::de::Error::custom("invalid flow modes"))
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

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApprovalContext {
    #[serde(
        default,
        deserialize_with = "optional_input",
        skip_serializing_if = "Option::is_none"
    )]
    pub last_user_prompt: Option<String>,
    #[serde(
        default,
        deserialize_with = "optional_input",
        skip_serializing_if = "Option::is_none"
    )]
    pub agent_excerpt: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApprovalQuestion {
    #[serde(deserialize_with = "option_id")]
    pub id: String,
    #[serde(deserialize_with = "input_text")]
    pub prompt: String,
    #[serde(deserialize_with = "options")]
    pub options: Vec<ApprovalOption>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub multi_select: Option<bool>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub allow_custom: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ApprovalOption {
    #[serde(deserialize_with = "option_id")]
    pub id: String,
    #[serde(deserialize_with = "text::<_, 200>")]
    pub label: String,
    #[serde(
        default,
        deserialize_with = "optional_input",
        skip_serializing_if = "Option::is_none"
    )]
    pub description: Option<String>,
    #[serde(
        default,
        deserialize_with = "optional_input",
        skip_serializing_if = "Option::is_none"
    )]
    pub preview: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub enum ApprovalAnswer {
    Options(#[serde(deserialize_with = "option_ids")] Vec<String>),
    Text(#[serde(deserialize_with = "input_text")] String),
}

pub type ApprovalAnswers = BTreeMap<String, ApprovalAnswer>;

#[derive(Clone, Debug)]
pub(crate) struct ApprovalReply {
    pub(crate) decision: ApprovalDecision,
    pub(crate) note: Option<String>,
    pub(crate) answers: Option<ApprovalAnswers>,
}

impl From<ApprovalDecision> for ApprovalReply {
    fn from(decision: ApprovalDecision) -> Self {
        Self {
            decision,
            note: None,
            answers: None,
        }
    }
}

fn valid_option_id(id: &str) -> bool {
    (1..=80).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn option_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let id = String::deserialize(d)?;
    if valid_option_id(&id) {
        Ok(id)
    } else {
        Err(serde::de::Error::custom("invalid option ID"))
    }
}

fn option_ids<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    let ids: Vec<String> = Vec::deserialize(d)?;
    if (1..=16).contains(&ids.len()) && ids.iter().all(|id| valid_option_id(id)) {
        Ok(ids)
    } else {
        Err(serde::de::Error::custom("invalid options"))
    }
}

fn options<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<ApprovalOption>, D::Error> {
    let values: Vec<ApprovalOption> = Vec::deserialize(d)?;
    if values.len() <= 16
        && values
            .iter()
            .map(|option| &option.id)
            .collect::<BTreeSet<_>>()
            .len()
            == values.len()
    {
        Ok(values)
    } else {
        Err(serde::de::Error::custom("invalid options"))
    }
}

pub(super) fn optional_questions<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<ApprovalQuestion>>, D::Error> {
    let values: Vec<ApprovalQuestion> = Vec::deserialize(d)?;
    if (1..=8).contains(&values.len())
        && values
            .iter()
            .map(|question| &question.id)
            .collect::<BTreeSet<_>>()
            .len()
            == values.len()
    {
        Ok(Some(values))
    } else {
        Err(serde::de::Error::custom("invalid questions"))
    }
}

pub(super) fn optional_answers<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<ApprovalAnswers>, D::Error> {
    let values = ApprovalAnswers::deserialize(d)?;
    if (1..=8).contains(&values.len()) && values.keys().all(|id| valid_option_id(id)) {
        Ok(Some(values))
    } else {
        Err(serde::de::Error::custom("invalid answers"))
    }
}

pub(super) fn input_text<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let value = text::<D, 4096>(d)?;
    if value.contains('\0') {
        Err(serde::de::Error::custom("invalid input text"))
    } else {
        Ok(value)
    }
}

pub(super) fn optional_input<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<String>, D::Error> {
    input_text(d).map(Some)
}

pub(super) fn optional_content<
    'de,
    D: serde::Deserializer<'de>,
    const MIN: usize,
    const MAX: usize,
>(
    d: D,
) -> Result<Option<String>, D::Error> {
    let value = String::deserialize(d)?;
    if (MIN..=MAX).contains(&value.encode_utf16().count()) && !value.contains('\0') {
        Ok(Some(value))
    } else {
        Err(serde::de::Error::custom("invalid content"))
    }
}

fn approval_target<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = text::<D, 4096>(deserializer)?;
    if value.contains('\0') {
        Err(serde::de::Error::custom("invalid approval target"))
    } else {
        Ok(value)
    }
}

pub(super) fn approval_description<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    let value = String::deserialize(deserializer)?;
    if value.encode_utf16().count() <= 4_096 && !value.contains('\0') {
        Ok(Some(value))
    } else {
        Err(serde::de::Error::custom("invalid approval description"))
    }
}
