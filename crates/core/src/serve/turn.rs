//! Project query cache and per-turn tool executor (`TurnTools`) for `kipivo-core serve`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use kipivo_agent::loop_runner::{ToolExecutor, ToolOutput};
use kipivo_agent::types::ToolSpec;
use kipivo_analysis::Project;
use kipivo_git::Git;
use kipivo_security::paths;
use serde_json::{Value, json};

use super::connection::Connection;
use crate::db::CoreDb;
use crate::reader;
use crate::storage;

const MAX_CACHED_PROJECTS: usize = 4;

#[derive(Default)]
pub(crate) struct ProjectCache {
    order: Vec<PathBuf>,
    entries: HashMap<PathBuf, Project>,
}

impl ProjectCache {
    pub(crate) fn query(&mut self, root: &Path, op: &str, target: &str) -> Result<Vec<u8>, String> {
        let canonical = paths::canonical_root(root.to_str().ok_or("invalid root")?)?;
        let git = Git::new(canonical.to_str().ok_or("invalid root")?)?;
        if !self.entries.contains_key(&canonical) {
            if self.order.len() >= MAX_CACHED_PROJECTS
                && let Some(evicted) = self.order.first().cloned()
            {
                self.order.remove(0);
                self.entries.remove(&evicted);
            }
            self.order.push(canonical.clone());
            self.entries
                .insert(canonical.clone(), Project::new(&canonical));
        }
        let project = self
            .entries
            .get_mut(&canonical)
            .ok_or_else(|| "project cache unavailable".to_string())?;
        reader::query(&git, project, op, target)
    }
}

pub(crate) struct TurnTools {
    pub(crate) run_id: String,
    pub(crate) root: Option<PathBuf>,
    pub(crate) allow_write: bool,
    pub(crate) broker_tools: Vec<ToolSpec>,
    pub(crate) projects: Arc<Mutex<ProjectCache>>,
    pub(crate) db: Arc<Mutex<CoreDb>>,
    pub(super) broker: Option<Arc<Connection>>,
}

impl TurnTools {
    pub(crate) fn specs(&self) -> Vec<ToolSpec> {
        let mut specs = Vec::new();
        if self.root.is_some() {
            specs.push(ToolSpec {
                name: "files".into(),
                description: "Find project files matching a query".into(),
                parameters: json!({
                    "type": "object",
                    "properties": {
                        "query": { "type": "string" },
                        "scope": { "type": "string" }
                    },
                    "required": ["query"]
                }),
            });
            specs.push(ToolSpec {
                name: "search".into(),
                description: "Search text in project files".into(),
                parameters: json!({
                    "type": "object",
                    "properties": {
                        "query": { "type": "string" },
                        "scope": { "type": "string" }
                    },
                    "required": ["query"]
                }),
            });
            specs.push(ToolSpec {
                name: "git_summary".into(),
                description: "Inspect read-only Git branch, HEAD, and ahead/behind summary".into(),
                parameters: json!({ "type": "object", "properties": {} }),
            });
            specs.push(ToolSpec {
                name: "read_file".into(),
                description: "Read a UTF-8 project file".into(),
                parameters: json!({
                    "type": "object",
                    "properties": { "path": { "type": "string" } },
                    "required": ["path"]
                }),
            });
            if self.allow_write {
                specs.push(ToolSpec {
                    name: "write_file".into(),
                    description:
                        "Atomically write a UTF-8 project file with automatic undo tracking".into(),
                    parameters: json!({
                        "type": "object",
                        "properties": {
                            "path": { "type": "string" },
                            "text": { "type": "string" }
                        },
                        "required": ["path", "text"]
                    }),
                });
            }
        }
        specs.extend_from_slice(&self.broker_tools);
        specs
    }
}

impl ToolExecutor for TurnTools {
    async fn execute(&self, name: &str, arguments: &Value) -> Result<ToolOutput, String> {
        if self.broker_tools.iter().any(|t| t.name == name) {
            return self
                .broker
                .as_ref()
                .ok_or("desktop broker unavailable")?
                .broker_call(&self.run_id, name, arguments)
                .await
                .map(ToolOutput::from);
        }

        let root = self.root.clone().ok_or("missing project root")?;
        let string_arg = |key: &str| {
            arguments[key]
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| format!("missing tool argument: {key}"))
        };
        let op = match name {
            "read_file" => {
                let path = string_arg("path")?;
                let snap =
                    tokio::task::spawn_blocking(move || storage::read_project_file(&root, &path))
                        .await
                        .map_err(|_| "read task panicked")??;
                return serde_json::to_string(&snap)
                    .map(ToolOutput::from)
                    .map_err(|_| "cannot encode snapshot".into());
            }
            "write_file" => {
                if !self.allow_write {
                    return Err("write permission not granted".into());
                }
                let path = string_arg("path")?;
                let text = string_arg("text")?;
                let db = self.db.clone();
                let result = tokio::task::spawn_blocking(move || {
                    db.lock()
                        .map_err(|_| "db poisoned")?
                        .write_file(&root, &path, &text, None)
                })
                .await
                .map_err(|_| "write task panicked")??;
                return Ok(ToolOutput {
                    text: json!(result.file).to_string(),
                    undo_id: Some(result.undo_id),
                });
            }
            "files" => "files",
            "search" => "search",
            "git_summary" => "git-summary",
            _ => return Err("unknown project tool".into()),
        };
        let target = if op == "git-summary" {
            String::new()
        } else {
            let mut obj = arguments.as_object().cloned().ok_or("invalid query")?;
            obj.entry("scope").or_insert_with(|| json!("agent"));
            if op == "search" {
                obj.entry("mode").or_insert_with(|| json!("literal"));
            }
            Value::Object(obj).to_string()
        };
        let projects = self.projects.clone();
        let bytes = tokio::task::spawn_blocking(move || {
            let mut guard = projects.lock().map_err(|_| "project cache poisoned")?;
            guard.query(&root, op, &target)
        })
        .await
        .map_err(|_| "tool task panicked")??;
        Ok(String::from_utf8_lossy(&bytes).into_owned().into())
    }
}
