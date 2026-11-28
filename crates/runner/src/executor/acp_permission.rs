use std::collections::HashSet;

use serde_json::Value;
use url::Url;

use super::field;
use crate::{
    approvals::PermissionRequest,
    wire::{ApprovalKind, ApprovalTarget, ApprovalTargetKind},
};

pub(super) fn permission(params: &Value) -> Option<(PermissionRequest, String)> {
    let call = &params["toolCall"];
    valid_metadata(&call["toolCallId"], 512)?;
    if !call["status"].is_null()
        && !matches!(call["status"].as_str(), Some("pending" | "in_progress"))
    {
        return None;
    }
    let (kind, target) = target(call)?;
    let description = if call["title"].is_null() {
        None
    } else {
        let title = field(call["title"].as_str()?, 2048);
        (!title.trim().is_empty()).then_some(title)
    };
    let allow_once = once_option(params["options"].as_array()?)?;
    Some((
        PermissionRequest {
            kind,
            target,
            description,
        },
        allow_once,
    ))
}

fn target(call: &Value) -> Option<(ApprovalKind, ApprovalTarget)> {
    let kind = call["kind"].as_str()?;
    let raw = &call["rawInput"];
    // ACP rawInput is tool-specific. Recognize the structured fields needed for an
    // exact policy target and decline requests for broader permission profiles.
    if !raw["additionalPermissions"].is_null() {
        return None;
    }
    let (permission, target, value) = match kind {
        "execute" | "fetch" => {
            if !raw.is_object() {
                return None;
            }
            match (kind, raw["command"].is_null(), raw["url"].is_null()) {
                ("execute", false, true) => (
                    ApprovalKind::ShellCommand,
                    ApprovalTargetKind::Command,
                    valid_metadata(&raw["command"], 4096)?.to_owned(),
                ),
                (_, true, false) => (
                    ApprovalKind::ExternalAction,
                    ApprovalTargetKind::Domain,
                    domain(&raw["url"])?,
                ),
                _ => return None,
            }
        }
        "edit" | "delete" | "move" => (
            ApprovalKind::ExternalAction,
            ApprovalTargetKind::Tool,
            kind.to_owned(),
        ),
        _ => return None,
    };
    Some((
        permission,
        ApprovalTarget {
            kind: target,
            value,
        },
    ))
}

fn domain(input: &Value) -> Option<String> {
    let input = valid_metadata(input, 4096)?;
    if !input.starts_with("https://") && !input.starts_with("http://") {
        return None;
    }
    let url = Url::parse(input).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    url.host_str().map(str::to_owned)
}

fn once_option(options: &[Value]) -> Option<String> {
    if options.len() > 32 {
        return None;
    }
    let mut once = None;
    let mut ids = HashSet::new();
    for option in options {
        let id = valid_metadata(&option["optionId"], 512)?;
        valid_metadata(&option["name"], 512)?;
        if !ids.insert(id) {
            return None;
        }
        match option["kind"].as_str()? {
            "allow_once" if once.is_none() => once = Some(id.to_owned()),
            "allow_always" | "reject_once" | "reject_always" => {}
            _ => return None,
        }
    }
    once
}

fn valid_metadata(value: &Value, maximum: usize) -> Option<&str> {
    let value = value.as_str()?;
    (!value.is_empty()
        && value.trim() == value
        && !value.chars().any(char::is_control)
        && value.encode_utf16().count() <= maximum)
        .then_some(value)
}
