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
                description:
                    "Read a UTF-8 project file (supports optional 1-based line offset and limit for large files)"
                        .into(),
                parameters: json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string" },
                        "offset": { "type": "integer", "minimum": 1 },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 2000 }
                    },
                    "required": ["path"]
                }),
            });
            specs.push(ToolSpec {
                name: "list_directory".into(),
                description: "List files and subdirectories in a project directory".into(),
                parameters: json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string" },
                        "offset": { "type": "integer", "minimum": 0 },
                        "cursor": { "type": "string" }
                    }
                }),
            });
            specs.push(ToolSpec {
                name: "outline".into(),
                description: "List top-level symbols and structure of a source file".into(),
                parameters: json!({
                    "type": "object",
                    "properties": { "path": { "type": "string" } },
                    "required": ["path"]
                }),
            });
            specs.push(ToolSpec {
                name: "find_definition".into(),
                description: "Find symbol definitions across the project".into(),
                parameters: json!({
                    "type": "object",
                    "properties": {
                        "query": { "type": "string" },
                        "path": { "type": "string" },
                        "offset": { "type": "integer", "minimum": 0 }
                    },
                    "required": ["query"]
                }),
            });
            specs.push(ToolSpec {
                name: "find_references".into(),
                description: "Find symbol references and call sites across the project".into(),
                parameters: json!({
                    "type": "object",
                    "properties": {
                        "query": { "type": "string" },
                        "path": { "type": "string" },
                        "offset": { "type": "integer", "minimum": 0 }
                    },
                    "required": ["query"]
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
                let offset = arguments["offset"]
                    .as_u64()
                    .and_then(|v| usize::try_from(v).ok())
                    .filter(|&v| v >= 1);
                let limit = arguments["limit"]
                    .as_u64()
                    .and_then(|v| usize::try_from(v).ok())
                    .filter(|&v| v >= 1);
                let snap =
                    tokio::task::spawn_blocking(move || storage::read_project_file(&root, &path))
                        .await
                        .map_err(|_| "read task panicked")??;
                return encode_paginated_file_snapshot(&snap, offset, limit).map(ToolOutput::from);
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
            "list_directory" => "list_directory",
            "outline" => "outline",
            "find_definition" => "find_definition",
            "find_references" => "find_references",
            _ => return Err("unknown project tool".into()),
        };
        let target = if op == "git-summary" {
            String::new()
        } else if op == "outline" {
            string_arg("path")?
        } else {
            let mut obj = arguments.as_object().cloned().ok_or("invalid query")?;
            if matches!(op, "files" | "search") {
                obj.entry("scope").or_insert_with(|| json!("agent"));
            }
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

const DEFAULT_READ_LINES: usize = 500;
const MAX_READ_LINES: usize = 2000;
// Keep serialized JSON well below loop_runner's 64 KiB tool-output ceiling so
// read_file always returns valid, parseable JSON with pagination metadata.
const MAX_READ_PAGE_BYTES: usize = 44 * 1024;

fn encode_paginated_file_snapshot(
    snap: &storage::FileSnapshot,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<String, String> {
    let lines: Vec<&str> = snap.text.split_inclusive('\n').collect();
    let total_lines = lines.len();
    let requested_offset = offset.unwrap_or(1).max(1);
    let max_lines = limit.unwrap_or(DEFAULT_READ_LINES).clamp(1, MAX_READ_LINES);

    if offset.is_none()
        && limit.is_none()
        && snap.text.len() <= MAX_READ_PAGE_BYTES
        && total_lines <= MAX_READ_LINES
    {
        return serde_json::to_string(&json!({
            "path": snap.path,
            "sha256": snap.sha256,
            "bytes": snap.bytes,
            "total_lines": total_lines,
            "offset": 1,
            "lines_returned": total_lines,
            "truncated": false,
            "text": snap.text,
        }))
        .map_err(|_| "cannot encode snapshot".into());
    }

    let start_idx = requested_offset.saturating_sub(1).min(total_lines);
    let mut page = String::new();
    let mut returned = 0usize;
    let mut byte_capped = false;
    for line in lines.iter().skip(start_idx).take(max_lines) {
        if !page.is_empty() && page.len() + line.len() > MAX_READ_PAGE_BYTES {
            byte_capped = true;
            break;
        }
        if page.is_empty() && line.len() > MAX_READ_PAGE_BYTES {
            let mut end = MAX_READ_PAGE_BYTES;
            while end > 0 && !line.is_char_boundary(end) {
                end -= 1;
            }
            page.push_str(&line[..end]);
            returned = 1;
            byte_capped = true;
            break;
        }
        page.push_str(line);
        returned += 1;
    }
    let next_idx = start_idx + returned;
    let has_more = next_idx < total_lines;
    let mut obj = json!({
        "path": snap.path,
        "sha256": snap.sha256,
        "bytes": snap.bytes,
        "total_lines": total_lines,
        "offset": requested_offset,
        "lines_returned": returned,
        "truncated": has_more || byte_capped,
        "text": page,
    });
    if has_more {
        obj["next_offset"] = json!(next_idx + 1);
    }
    serde_json::to_string(&obj).map_err(|_| "cannot encode snapshot".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paginates_large_file_into_valid_json_pages_with_next_offset() {
        let mut big = String::new();
        for i in 1..=1500 {
            big.push_str(&format!("line {i:04}: {}\n", "x".repeat(64)));
        }
        assert!(big.len() > 96 * 1024);
        let bytes = big.len();
        let snap = storage::FileSnapshot {
            path: "big.txt".into(),
            sha256: "abc123".into(),
            bytes,
            text: big,
        };

        let first_raw = encode_paginated_file_snapshot(&snap, None, None).unwrap();
        let first: Value = serde_json::from_str(&first_raw).expect("page 1 must be valid JSON");
        assert_eq!(first["truncated"], json!(true));
        assert_eq!(first["offset"], json!(1));
        assert_eq!(first["total_lines"], json!(1500));
        let next = first["next_offset"].as_u64().expect("next_offset present") as usize;
        assert!(next > 1 && next <= 501);
        assert!(first_raw.len() < 64 * 1024);

        // Read the tail page and confirm the final line is reachable.
        let tail_raw = encode_paginated_file_snapshot(&snap, Some(1495), Some(20)).unwrap();
        let tail: Value = serde_json::from_str(&tail_raw).expect("tail page must be valid JSON");
        assert_eq!(tail["truncated"], json!(false));
        assert!(tail["next_offset"].is_null());
        assert!(tail["text"].as_str().unwrap().contains("line 1500:"));
    }

    #[tokio::test]
    async fn executes_code_analysis_tools_via_turn_tools() {
        let dir = std::env::temp_dir().join(format!(
            "kipivo-turn-tools-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("math.ts"),
            "export function addNumbers(a: number, b: number) { return a + b; }\nexport const sum = addNumbers(1, 2);\n",
        )
        .unwrap();
        let db_path = dir.join("state.sqlite");
        let tools = TurnTools {
            run_id: "run-analysis".into(),
            root: Some(dir.clone()),
            allow_write: false,
            broker_tools: vec![],
            projects: Arc::new(Mutex::new(ProjectCache::default())),
            db: Arc::new(Mutex::new(CoreDb::open(&db_path).unwrap())),
            broker: None,
        };

        let listed = tools.execute("list_directory", &json!({})).await.unwrap();
        assert!(listed.text.contains("math.ts"));

        let outlined = tools
            .execute("outline", &json!({"path": "math.ts"}))
            .await
            .unwrap();
        assert!(outlined.text.contains("addNumbers"));

        let defs = tools
            .execute("find_definition", &json!({"query": "addNumbers"}))
            .await
            .unwrap();
        assert!(defs.text.contains("math.ts"));

        let refs = tools
            .execute("find_references", &json!({"query": "addNumbers"}))
            .await
            .unwrap();
        assert!(refs.text.contains("math.ts"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
