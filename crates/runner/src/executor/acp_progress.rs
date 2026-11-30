use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

use anyhow::{Result, ensure};
use serde_json::Value;

use super::super::{field, file, text, tool};
use crate::spool::Events;

pub(super) struct Progress {
    root: PathBuf,
    events: Events,
    tools: HashMap<String, ToolProgress>,
    pub(super) summary: String,
}

#[derive(Default)]
struct ToolProgress {
    kind: Option<String>,
    title: Option<String>,
    changes: Vec<(String, &'static str)>,
    completed: bool,
}

impl Progress {
    pub(super) fn new(root: PathBuf, events: Events) -> Self {
        Self {
            root,
            events,
            tools: HashMap::new(),
            summary: String::new(),
        }
    }

    pub(super) fn update(&mut self, update: &Value) -> Result<()> {
        match update["sessionUpdate"].as_str() {
            Some(kind @ ("agent_message_chunk" | "agent_thought_chunk"))
                if update["content"]["type"] == "text" =>
            {
                if let Some(chunk) = update["content"]["text"].as_str() {
                    let thought = kind == "agent_thought_chunk";
                    text(&self.events, thought, chunk)?;
                    if !thought {
                        let remaining = 16 * 1024 - self.summary.len();
                        self.summary.push_str(&field(chunk, remaining));
                    }
                }
            }
            Some("tool_call" | "tool_call_update") => self.tool_update(update)?,
            _ => {}
        }
        Ok(())
    }

    fn tool_update(&mut self, update: &Value) -> Result<()> {
        let Some(id) = update["toolCallId"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= 512)
        else {
            return Ok(());
        };
        let status = update["status"].as_str();
        let detail = update["content"].as_array().and_then(|items| {
            items.iter().find_map(|item| {
                (item["type"] == "content" && item["content"]["type"] == "text")
                    .then(|| item["content"]["text"].as_str())
                    .flatten()
            })
        });
        let is_new = !self.tools.contains_key(id);
        ensure!(
            !is_new || self.tools.len() < 4_096,
            "ACP tool call limit exceeded"
        );
        let state = self.tools.entry(id.into()).or_default();
        if state.completed {
            return Ok(());
        }
        if let Some(kind) = update["kind"].as_str() {
            state.kind = Some(field(kind, 64));
        }
        if let Some(title) = update["title"].as_str() {
            state.title = Some(field(title, 2048));
        }
        let finished = matches!(status, Some("completed" | "failed"));
        if is_new {
            tool(
                &self.events,
                false,
                id,
                state.title.as_deref(),
                status.filter(|_| !finished),
                detail.filter(|_| !finished),
            )?;
        }
        let changes = reported_changes(update, &self.root, state.kind.as_deref());
        for (path, operation) in changes {
            if let Some(existing) = state
                .changes
                .iter_mut()
                .find(|(existing, _)| *existing == path)
            {
                existing.1 = operation;
            } else if state.changes.len() < 256 {
                state.changes.push((path, operation));
            }
        }
        if finished {
            if matches!(state.kind.as_deref(), Some("execute" | "terminal"))
                && let Some(output) = detail
            {
                self.events.terminal.record(output);
            }
            tool(
                &self.events,
                true,
                id,
                state.title.as_deref(),
                status,
                detail,
            )?;
            if status == Some("completed") {
                for (path, operation) in &state.changes {
                    file(&self.events, path, Some(operation))?;
                }
            }
            *state = ToolProgress {
                completed: true,
                ..ToolProgress::default()
            };
        }
        Ok(())
    }
}

fn reported_changes(
    update: &Value,
    root: &Path,
    kind: Option<&str>,
) -> Vec<(String, &'static str)> {
    fn path_under_root(value: &Value, root: &Path) -> Option<String> {
        let path = Path::new(value.as_str()?).strip_prefix(root).ok()?;
        if path.as_os_str().is_empty()
            || !path
                .components()
                .all(|part| matches!(part, std::path::Component::Normal(_)))
        {
            return None;
        }
        Some(field(path.to_str()?, 4096))
    }
    let diffs = update["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            if item["type"] != "diff" {
                return None;
            }
            let operation = match (item["oldText"].is_string(), item["newText"].is_string()) {
                (true, true) => "modified",
                (true, false) => "deleted",
                (false, true) => "created",
                _ => return None,
            };
            Some((path_under_root(&item["path"], root)?, operation))
        })
        .take(256)
        .collect::<Vec<_>>();
    if !diffs.is_empty() {
        return diffs;
    }
    let operation = match kind {
        Some("edit") => "modified",
        Some("delete") => "deleted",
        Some("move") => "moved",
        _ => return vec![],
    };
    update["locations"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| Some((path_under_root(&item["path"], root)?, operation)))
        .take(256)
        .collect()
}
