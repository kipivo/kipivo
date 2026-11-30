use std::collections::HashSet;

use serde_json::Value;
use url::Url;

use super::field;
use crate::{
    approvals::{ApprovalDetails, PermissionRequest},
    wire::{ApprovalKind, ApprovalTarget, ApprovalTargetKind},
};

pub(super) fn permission(params: &Value) -> Option<(PermissionRequest, String, Option<String>)> {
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
    let (allow_once, reject_once) = once_option(params["options"].as_array()?)?;
    Some((
        PermissionRequest {
            kind,
            target,
            description,
            details: preview(call),
        },
        allow_once,
        reject_once,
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

fn once_option(options: &[Value]) -> Option<(String, Option<String>)> {
    if options.len() > 32 {
        return None;
    }
    let mut once = None;
    let mut reject = None;
    let mut ids = HashSet::new();
    for option in options {
        let id = valid_metadata(&option["optionId"], 512)?;
        valid_metadata(&option["name"], 512)?;
        if !ids.insert(id) {
            return None;
        }
        match option["kind"].as_str()? {
            "allow_once" if once.is_none() => once = Some(id.to_owned()),
            "reject_once" if reject.is_none() => reject = Some(id.to_owned()),
            "allow_always" | "reject_always" => {}
            _ => return None,
        }
    }
    Some((once?, reject))
}

fn valid_metadata(value: &Value, maximum: usize) -> Option<&str> {
    let value = value.as_str()?;
    (!value.is_empty()
        && value.trim() == value
        && !value.chars().any(char::is_control)
        && value.encode_utf16().count() <= maximum)
        .then_some(value)
}

fn preview(call: &Value) -> ApprovalDetails {
    if call["kind"] != "edit" {
        return ApprovalDetails::default();
    }
    const MAX: usize = 12_000;
    let raw = &call["rawInput"];
    let mut patch = raw["patch"].as_str().map(str::to_owned);
    let mut omitted = false;
    if patch.is_none()
        && let Some(items) = call["content"].as_array()
    {
        let mut rendered = String::new();
        let mut diffs = items.iter().filter(|item| item["type"] == "diff");
        for item in diffs.by_ref().take(8) {
            let name = item["path"]
                .as_str()
                .and_then(|path| std::path::Path::new(path).file_name())
                .and_then(|name| name.to_str())
                .unwrap_or("file");
            let name = field(name.lines().next().unwrap_or("file"), 200);
            let old = item["oldText"].as_str().unwrap_or("").lines();
            let new = item["newText"].as_str().unwrap_or("").lines();
            use std::fmt::Write;
            let _ = writeln!(
                rendered,
                "--- a/{name}\n+++ b/{name}\n@@ -1,{} +1,{} @@",
                old.clone().count(),
                new.clone().count()
            );
            for (prefix, lines) in [('-', old), ('+', new)] {
                for line in lines {
                    let _ = writeln!(rendered, "{prefix}{line}");
                    if rendered.len() > MAX {
                        break;
                    }
                }
            }
            if rendered.len() > MAX {
                break;
            }
        }
        omitted = diffs.next().is_some();
        patch = (!rendered.is_empty()).then_some(rendered);
    }
    let Some(patch) = patch else {
        return ApprovalDetails::default();
    };
    let excerpt = field(&patch, MAX);
    ApprovalDetails {
        patch_truncated: Some(omitted || excerpt != patch),
        patch_preview: Some(excerpt),
        ..ApprovalDetails::default()
    }
}
