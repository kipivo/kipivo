use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer, Serialize};

use super::{
    PROTOCOL_VERSION,
    interaction::ExecutorFeatures,
    validation::{cleanup_ids, cursor, id, literal_bool, optional_enabled, present},
};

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

fn valid_profile(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

pub(super) fn optional_profile<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<String>, D::Error> {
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
