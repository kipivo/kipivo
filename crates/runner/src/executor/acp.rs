use std::{collections::HashSet, path::Path, time::Duration};

use anyhow::{Context, Result, bail, ensure};
use futures_util::{StreamExt, stream::FuturesUnordered};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    process::Command,
};
use tokio_util::sync::CancellationToken;

use super::{AgentExecutor, Execution, PermissionPort, Task, acp_permission::permission, field};
use crate::{job::RUN_TIMEOUT, process, spool::Events, wire::ApprovalDecision};

#[path = "acp_progress.rs"]
mod progress;
use progress::Progress;

const PROTOCOL_VERSION: u64 = 1;
const MAX_FRAME: usize = 1024 * 1024;
const MAX_PENDING_PERMISSIONS: usize = 32;
const CANCEL_REPLY_GRACE: Duration = Duration::from_millis(100);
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
        self.probe().await.is_some()
    }

    pub(super) async fn probe(self) -> Option<Value> {
        let cwd = std::env::current_dir().ok()?;
        process::run_stdio(
            self.command(&cwd),
            PROBE_TIMEOUT,
            Duration::ZERO,
            &CancellationToken::new(),
            async |input, output| Rpc::new(input, output).initialize().await,
        )
        .await
        .ok()
    }

    pub(super) fn program(self) -> &'static str {
        self.program
    }
}

impl AgentExecutor for Adapter {
    fn name(&self) -> &'static str {
        self.name
    }

    fn run(
        &self,
        task: Task,
        events: Events,
        permissions: PermissionPort,
        cancel: CancellationToken,
    ) -> Execution {
        let command = self.command(&task.cwd);
        Box::pin(async move {
            process::run_stdio(
                command,
                RUN_TIMEOUT,
                CANCEL_REPLY_GRACE,
                &cancel,
                async |input, output| {
                    Rpc::new(input, output)
                        .execute(task, events, permissions)
                        .await
                },
            )
            .await
        })
    }
}

struct Rpc<Input, Output> {
    input: Input,
    output: BufReader<Output>,
    next_id: u32,
    session_id: Option<String>,
    permissions: Option<PermissionPort>,
}

impl<Input: AsyncWrite + Unpin, Output: AsyncRead + Unpin> Rpc<Input, Output> {
    fn new(input: Input, output: Output) -> Self {
        Self {
            input,
            output: BufReader::new(output),
            next_id: 0,
            session_id: None,
            permissions: None,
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
        let mut pending = FuturesUnordered::new();
        let mut pending_ids = HashSet::new();
        let permissions = self
            .permissions
            .clone()
            .filter(|_| method == "session/prompt");
        loop {
            let remaining = MAX_FRAME + 1 - frame.len();
            let mut bounded = (&mut self.output).take(remaining as u64);
            let read = tokio::select! {
                biased;
                _ = cancelled(permissions.as_ref()) => {
                    drop(pending);
                    for id in pending_ids {
                        self.respond_permission(id, None).await?;
                    }
                    bail!("ACP prompt cancelled");
                }
                Some((id, option)) = pending.next(), if !pending.is_empty() => {
                    pending_ids.remove(&id);
                    let option: Option<String> = option;
                    let option = option.filter(|_| {
                        permissions.as_ref().is_some_and(|port| !port.is_cancelled())
                    });
                    self.respond_permission(id, option).await?;
                    continue;
                }
                read = bounded.read_until(b'\n', &mut frame) => read?,
            };
            ensure!(read > 0, "ACP agent closed stdout during {method}");
            ensure!(
                frame.len() <= MAX_FRAME && frame.ends_with(b"\n"),
                "ACP frame is oversized or unterminated"
            );
            let message: Value =
                serde_json::from_slice(&frame).context("invalid ACP JSON frame")?;
            frame.clear();
            ensure!(message["jsonrpc"] == "2.0", "invalid ACP JSON-RPC version");
            if let Some(incoming_method) = message["method"].as_str() {
                if let Some(incoming_id) = message.get("id") {
                    ensure!(valid_rpc_id(incoming_id), "invalid ACP request id");
                    ensure!(
                        !pending_ids.contains(incoming_id),
                        "duplicate pending ACP request id"
                    );
                    if incoming_method == "session/request_permission" {
                        let params = &message["params"];
                        if let Some(port) = permissions.clone()
                            && params["sessionId"]
                                .as_str()
                                .is_some_and(|id| self.session_id.as_deref() == Some(id))
                            && pending_ids.len() < MAX_PENDING_PERMISSIONS
                            && let Some((request, option)) = permission(params)
                        {
                            let id = incoming_id.clone();
                            pending_ids.insert(id.clone());
                            pending.push(async move {
                                let allowed =
                                    port.decide(request).await == ApprovalDecision::Approve;
                                (id, allowed.then_some(option))
                            });
                        } else {
                            self.respond_permission(incoming_id.clone(), None).await?;
                        }
                    } else {
                        self.send(json!({"jsonrpc":"2.0", "id":incoming_id, "error":{"code":-32601,"message":"Method not found"}})).await?;
                    }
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

    async fn respond_permission(&mut self, id: Value, option_id: Option<String>) -> Result<()> {
        let outcome = match option_id {
            Some(option_id) => json!({"outcome":"selected", "optionId":option_id}),
            None => json!({"outcome":"cancelled"}),
        };
        self.send(json!({"jsonrpc":"2.0", "id":id, "result":{"outcome":outcome}}))
            .await
    }

    async fn initialize(&mut self) -> Result<Value> {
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
        Ok(result)
    }

    async fn execute(
        mut self,
        mut task: Task,
        events: Events,
        permissions: PermissionPort,
    ) -> Result<String> {
        self.permissions = Some(permissions);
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
        let mut progress = Progress::new(task.cwd.clone(), events);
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

async fn cancelled(permissions: Option<&PermissionPort>) {
    match permissions {
        Some(port) => port.cancelled().await,
        None => std::future::pending().await,
    }
}

fn valid_rpc_id(id: &Value) -> bool {
    id.is_i64()
        || id.is_u64()
        || id
            .as_str()
            .is_some_and(|id| !id.is_empty() && id.len() <= 512)
}

#[cfg(test)]
#[path = "acp_tests.rs"]
mod tests;
