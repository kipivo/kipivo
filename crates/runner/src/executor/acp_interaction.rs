use std::{
    collections::BTreeMap,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{Result, bail};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::field;
use crate::{
    approvals::{ApprovalDetails, PermissionRequest},
    spool::Events,
    wire::{
        ApprovalAnswer, ApprovalContext, ApprovalDecision, ApprovalKind, ApprovalOption,
        ApprovalQuestion, ApprovalReply, ApprovalTarget, ApprovalTargetKind,
    },
};

pub(super) fn bounded(value: &str, max: usize) -> Option<String> {
    let value = field(value.trim(), max);
    (!value.is_empty()).then_some(value)
}

pub(super) fn interaction_request(
    kind: ApprovalKind,
    target: &str,
    details: ApprovalDetails,
) -> PermissionRequest {
    PermissionRequest {
        kind,
        target: ApprovalTarget {
            kind: ApprovalTargetKind::Tool,
            value: target.into(),
        },
        description: None,
        details,
    }
}

pub(super) fn plan_request(plan: &str, prompt: &str) -> Option<PermissionRequest> {
    Some(interaction_request(
        ApprovalKind::PlanReview,
        "agent.plan",
        ApprovalDetails {
            context: Some(ApprovalContext {
                last_user_prompt: bounded(prompt, 1024),
                agent_excerpt: None,
            }),
            plan_markdown: bounded(plan, 16_000),
            ..ApprovalDetails::default()
        },
    ))
    .filter(|request| request.details.plan_markdown.is_some())
}

pub(super) struct Elicitation {
    questions: Vec<ApprovalQuestion>,
}

impl Elicitation {
    pub(super) fn parse(params: &Value) -> Option<Self> {
        if params["mode"] != "form" || !params["requestId"].is_null() {
            return None;
        }
        let schema = &params["requestedSchema"];
        let properties = schema["properties"].as_object()?;
        if schema["type"] != "object" || properties.is_empty() || properties.len() > 8 {
            return None;
        }
        let mut questions = Vec::new();
        for (id, field) in properties {
            let multi = field["type"] == "array";
            if (!multi && field["type"] != "string") || !valid_key(id) {
                return None;
            }
            let prompt = bounded(
                field["title"]
                    .as_str()
                    .or(field["description"].as_str())
                    .or(params["message"].as_str())?,
                1024,
            )?;
            let choice_schema = if multi { &field["items"] } else { field };
            let mut options = Vec::new();
            if let Some(values) = choice_schema["enum"].as_array() {
                for (index, option) in values.iter().enumerate() {
                    options.push(ApprovalOption {
                        id: format!("choice_{index}"),
                        // Keep the semantic value intact for translation back to the Agent.
                        label: exact_choice(option.as_str()?)?,
                        description: None,
                        preview: None,
                    });
                }
            }
            if let Some(values) = choice_schema["oneOf"].as_array() {
                for (index, option) in values.iter().enumerate() {
                    options.push(ApprovalOption {
                        id: format!("choice_{}", options.len()),
                        label: exact_choice(option["const"].as_str()?)?,
                        description: bounded(option["title"].as_str().unwrap_or(""), 256),
                        preview: None,
                    });
                    if index >= 16 {
                        return None;
                    }
                }
            }
            if options.len() > 16 || (multi && options.is_empty()) {
                return None;
            }
            questions.push(ApprovalQuestion {
                id: id.clone(),
                prompt,
                allow_custom: Some(options.is_empty()),
                options,
                multi_select: multi.then_some(true),
            });
        }
        Some(Self { questions })
    }

    pub(super) fn request(&self, context: ApprovalContext) -> PermissionRequest {
        interaction_request(
            ApprovalKind::AgentQuestion,
            "agent.question",
            ApprovalDetails {
                context: Some(context),
                questions: Some(self.questions.clone()),
                ..ApprovalDetails::default()
            },
        )
    }

    pub(super) fn response(&self, reply: ApprovalReply) -> Value {
        if reply.decision == ApprovalDecision::Approve
            && let Some(content) = reply.answers.and_then(|answers| {
                self.questions
                    .iter()
                    .map(|question| {
                        let answer = answers.get(&question.id)?;
                        let lookup = |id: &str| {
                            question
                                .options
                                .iter()
                                .find(|option| option.id == id)
                                .map(|option| option.label.clone())
                        };
                        let value = match answer {
                            ApprovalAnswer::Options(ids) => {
                                let options = ids
                                    .iter()
                                    .map(|id| lookup(id))
                                    .collect::<Option<Vec<_>>>()?;
                                if question.multi_select == Some(true) {
                                    json!(options)
                                } else if options.len() == 1 {
                                    json!(options[0])
                                } else {
                                    return None;
                                }
                            }
                            ApprovalAnswer::Text(text) if question.options.is_empty() => {
                                json!(text)
                            }
                            _ => return None,
                        };
                        Some((question.id.clone(), value))
                    })
                    .collect::<Option<BTreeMap<_, _>>>()
            })
        {
            return json!({"action": "accept", "content": content});
        }
        json!({"action": "decline"})
    }
}

fn exact_choice(value: &str) -> Option<String> {
    let label = bounded(value, 200)?;
    (label == value).then_some(label)
}

fn valid_key(key: &str) -> bool {
    (1..=80).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

#[derive(Debug)]
pub(super) struct UsageReset(pub(super) Duration);

impl std::fmt::Display for UsageReset {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("agent usage limit reached")
    }
}

impl std::error::Error for UsageReset {}

pub(super) fn usage_reset(data: &Value, now: SystemTime) -> Option<UsageReset> {
    if !matches!(
        data.get("kind")
            .or_else(|| data.get("type"))
            .and_then(Value::as_str),
        Some("rate_limit" | "usage_limit" | "rate_limit_exceeded" | "usage_limit_reached")
    ) {
        return None;
    }
    let timestamp = data
        .get("reset_at")
        .or_else(|| data.get("resetAt"))?
        .as_u64()?;
    let reset = if timestamp >= 1_000_000_000_000 {
        Duration::from_millis(timestamp)
    } else {
        Duration::from_secs(timestamp)
    };
    let delay = UNIX_EPOCH.checked_add(reset)?.duration_since(now).ok()?;
    (!delay.is_zero() && delay <= Duration::from_secs(6 * 60 * 60)).then_some(UsageReset(delay))
}

pub(super) async fn wait_for_reset(
    events: &Events,
    delay: Duration,
    cancel: &CancellationToken,
) -> Result<()> {
    events.emit(
        "agent.status",
        json!({"status": "waiting_for_usage_reset", "waitMs": delay.as_millis()}),
    )?;
    tokio::select! {
        biased;
        _ = cancel.cancelled() => bail!("ACP prompt cancelled"),
        _ = tokio::time::sleep(delay) => Ok(()),
    }
}
