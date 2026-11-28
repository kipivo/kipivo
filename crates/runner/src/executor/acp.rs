use std::{collections::HashMap, path::Path, time::Duration};

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    process::Command,
};
use tokio_util::sync::CancellationToken;

use super::{AgentExecutor, Execution, Task, field, file, text, tool};
use crate::{job::RUN_TIMEOUT, process, spool::Events};

const PROTOCOL_VERSION: u64 = 1;
const MAX_FRAME: usize = 1024 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy)]
pub(super) struct Adapter {
    name: &'static str,
    program: &'static str,
    args: &'static [&'static str],
    env: &'static [(&'static str, &'static str)],
}

pub(super) const INSTALLED_ADAPTERS: &[Adapter] = &[
    Adapter {
        name: "codex",
        program: "codex-acp",
        args: &[],
        env: &[("INITIAL_AGENT_MODE", "workspace-write")],
    },
    Adapter {
        name: "gemini",
        program: "gemini",
        args: &["--experimental-acp", "--sandbox"],
        env: &[],
    },
];

impl Adapter {
    fn command(self, cwd: &Path) -> Command {
        let mut command = process::command(self.program, cwd);
        command.args(self.args).envs(self.env.iter().copied());
        command
    }

    pub(super) async fn detect(self) -> bool {
        let Ok(cwd) = std::env::current_dir() else {
            return false;
        };
        process::run_stdio(
            self.command(&cwd),
            PROBE_TIMEOUT,
            &CancellationToken::new(),
            async |input, output| Rpc::new(input, output).initialize().await,
        )
        .await
        .is_ok()
    }
}

impl AgentExecutor for Adapter {
    fn name(&self) -> &'static str {
        self.name
    }

    fn run(&self, task: Task, events: Events, cancel: CancellationToken) -> Execution {
        let command = self.command(&task.cwd);
        Box::pin(async move {
            process::run_stdio(command, RUN_TIMEOUT, &cancel, async |input, output| {
                Rpc::new(input, output).execute(task, events).await
            })
            .await
        })
    }
}

struct Rpc<Input, Output> {
    input: Input,
    output: BufReader<Output>,
    next_id: u32,
    session_id: Option<String>,
}

impl<Input: AsyncWrite + Unpin, Output: AsyncRead + Unpin> Rpc<Input, Output> {
    fn new(input: Input, output: Output) -> Self {
        Self {
            input,
            output: BufReader::new(output),
            next_id: 0,
            session_id: None,
        }
    }

    async fn send(&mut self, value: Value) -> Result<()> {
        let mut bytes = serde_json::to_vec(&value)?;
        bytes.push(b'\n');
        self.input
            .write_all(&bytes)
            .await
            .context("write ACP frame")
    }

    async fn request(
        &mut self,
        method: &str,
        params: Value,
        mut progress: Option<&mut Progress>,
    ) -> Result<Value> {
        let id = self.next_id;
        self.next_id += 1;
        self.send(json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params}))
            .await?;
        let mut frame = Vec::new();
        loop {
            frame.clear();
            let read = (&mut self.output)
                .take(MAX_FRAME as u64 + 1)
                .read_until(b'\n', &mut frame)
                .await?;
            ensure!(read > 0, "ACP agent closed stdout during {method}");
            ensure!(
                read <= MAX_FRAME && frame.ends_with(b"\n"),
                "ACP frame is oversized or unterminated"
            );
            let message: Value =
                serde_json::from_slice(&frame).context("invalid ACP JSON frame")?;
            ensure!(message["jsonrpc"] == "2.0", "invalid ACP JSON-RPC version");
            if let Some(incoming_method) = message["method"].as_str() {
                if let Some(incoming_id) = message.get("id") {
                    self.respond(incoming_method, incoming_id.clone()).await?;
                } else if incoming_method == "session/update"
                    && self
                        .session_id
                        .as_deref()
                        .zip(message["params"]["sessionId"].as_str())
                        .is_some_and(|(expected, actual)| expected == actual)
                    && let Some(progress) = progress.as_deref_mut()
                {
                    progress.update(&message["params"]["update"])?;
                }
            } else {
                ensure!(
                    message["id"] == id,
                    "unexpected ACP response id during {method}"
                );
                if let Some(error) = message.get("error") {
                    let code = error["code"].as_i64().context("invalid ACP error code")?;
                    let detail = field(error["message"].as_str().unwrap_or_default(), 4096);
                    bail!("ACP {method} failed ({code}): {detail}");
                }
                return message
                    .get("result")
                    .cloned()
                    .context("ACP response lacks result");
            }
        }
    }

    async fn respond(&mut self, method: &str, id: Value) -> Result<()> {
        // The Agent owns tools in this worktree. The Runner grants no extra permissions
        // and advertises no filesystem, terminal, or MCP services on the client side.
        let response = match method {
            "session/request_permission" => {
                json!({"jsonrpc":"2.0", "id":id, "result":{"outcome":{"outcome":"cancelled"}}})
            }
            _ => {
                json!({"jsonrpc":"2.0", "id":id, "error":{"code":-32601,"message":"Method not found"}})
            }
        };
        self.send(response).await
    }

    async fn initialize(&mut self) -> Result<()> {
        let result = self
            .request(
                "initialize",
                json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "clientCapabilities": {},
                    "clientInfo": {"name": "kipivo", "version": crate::version()},
                }),
                None,
            )
            .await?;
        ensure!(
            result["protocolVersion"].as_u64() == Some(PROTOCOL_VERSION),
            "unsupported ACP protocol version"
        );
        Ok(())
    }

    async fn execute(mut self, mut task: Task, events: Events) -> Result<String> {
        self.initialize().await?;
        let cwd = task
            .cwd
            .to_str()
            .context("ACP worktree path is not UTF-8")?;
        let session = self
            .request("session/new", json!({"cwd":cwd, "mcpServers":[]}), None)
            .await?;
        let session_id = session["sessionId"]
            .as_str()
            .filter(|value| !value.is_empty())
            .context("ACP session/new did not return a session ID")?;
        self.session_id = Some(session_id.into());
        if let Some(model) = &task.model {
            if let Some(option) = session["configOptions"].as_array().and_then(|options| {
                options
                    .iter()
                    .find(|option| option["category"] == "model" && option["type"] == "select")
            }) {
                let id = option["id"]
                    .as_str()
                    .context("ACP model option lacks an ID")?;
                if option["currentValue"] != *model {
                    self.request(
                        "session/set_config_option",
                        json!({"sessionId":session_id, "configId":id, "value":model}),
                        None,
                    )
                    .await?;
                }
            } else {
                // Some v1 agents advertise the older model selection method via `models`.
                ensure!(
                    session["models"].is_object(),
                    "this ACP agent does not advertise model selection"
                );
                if session["models"]["currentModelId"] != *model {
                    self.request(
                        "session/set_model",
                        json!({"sessionId":session_id, "modelId":model}),
                        None,
                    )
                    .await?;
                }
            }
        }
        let mut progress = Progress {
            root: task.cwd.clone(),
            events,
            tools: HashMap::new(),
            summary: String::new(),
        };
        let result = self.request("session/prompt", json!({"sessionId":session_id, "prompt":[{"type":"text", "text":task.take_prompt()}]}), Some(&mut progress)).await?;
        let stop = result["stopReason"]
            .as_str()
            .context("ACP prompt response lacks a stop reason")?;
        ensure!(
            stop == "end_turn",
            "ACP turn ended with {}",
            field(stop, 128)
        );
        if progress.summary.trim().is_empty() {
            Ok("Agent completed".into())
        } else {
            Ok(progress.summary)
        }
    }
}

struct Progress {
    root: std::path::PathBuf,
    events: Events,
    tools: HashMap<String, ToolProgress>,
    summary: String,
}

#[derive(Default)]
struct ToolProgress {
    kind: Option<String>,
    title: Option<String>,
    changes: Vec<(String, &'static str)>,
    completed: bool,
}

impl Progress {
    fn update(&mut self, update: &Value) -> Result<()> {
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

#[cfg(test)]
#[path = "acp_tests.rs"]
mod tests;
