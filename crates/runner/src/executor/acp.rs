use std::{
    collections::VecDeque,
    path::Path,
    time::{Duration, SystemTime},
};

use anyhow::{Context, Result, bail, ensure};
use futures_util::{FutureExt, StreamExt, future::BoxFuture, stream::FuturesUnordered};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    process::Command,
};
use tokio_util::sync::CancellationToken;

use super::acp_interaction::{Elicitation, bounded, usage_reset};
use super::{AgentExecutor, Execution, PermissionPort, Task, acp_permission::permission, field};
use crate::{
    job::RUN_TIMEOUT,
    process,
    spool::Events,
    wire::{ApprovalContext, ApprovalDecision, ExecutorFeatures, RunFlowMode},
};

#[path = "acp_progress.rs"]
mod progress;
use progress::Progress;
#[path = "acp_turn.rs"]
mod turn;
use turn::PlanningMode;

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
    planning: bool,
}

pub(super) const INSTALLED_ADAPTERS: &[Adapter] = &[
    Adapter {
        name: "codex",
        program: "codex-acp",
        args: &[],
        env: &[("INITIAL_AGENT_MODE", "workspace-write")],
        planning: false,
    },
    Adapter {
        name: "gemini",
        program: "gemini",
        args: &["--experimental-acp", "--sandbox"],
        env: &[],
        planning: false,
    },
];

impl Adapter {
    fn command(self, cwd: &Path) -> Command {
        let mut command = process::command(self.program, cwd);
        command.args(self.args).envs(self.env.iter().copied());
        command
    }

    pub(super) async fn detect(mut self) -> Option<Self> {
        self.probe().await?;
        if self.name == "codex" {
            self.planning = self.probe_planning().await;
        }
        Some(self)
    }

    async fn probe_planning(self) -> bool {
        let Ok(dir) = tempfile::tempdir() else {
            return false;
        };
        let Some(cwd) = dir.path().to_str() else {
            return false;
        };
        process::run_stdio(
            self.command(dir.path()),
            PROBE_TIMEOUT,
            Duration::ZERO,
            &CancellationToken::new(),
            async |input, output| {
                let mut rpc = Rpc::new(input, output);
                rpc.initialize().await?;
                let session = rpc
                    .request("session/new", json!({"cwd":cwd,"mcpServers":[]}), None)
                    .await?;
                let id = session["sessionId"]
                    .as_str()
                    .context("missing session ID")?;
                let mode = PlanningMode::detect(&session).context("no read-only workspace mode")?;
                mode.set(&mut rpc, id, "read-only").await
            },
        )
        .await
        .is_ok()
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

    fn profile_agent(&self) -> Option<super::terminal::TerminalAgent> {
        (self.name == "codex").then_some(super::terminal::TerminalAgent::Codex)
    }

    fn features(&self) -> ExecutorFeatures {
        let flow_modes = if self.planning {
            vec![
                RunFlowMode::Run,
                RunFlowMode::AnalyzeThenDo,
                RunFlowMode::WaitForGo,
            ]
        } else {
            vec![RunFlowMode::Run]
        };
        ExecutorFeatures {
            flow_modes,
            questions: Some(true),
            queue: Some(true),
            steer: None,
        }
    }

    fn run(
        &self,
        task: Task,
        events: Events,
        permissions: PermissionPort,
        cancel: CancellationToken,
    ) -> Execution {
        let mut command = self.command(&task.cwd);
        if let Some(profile) = &task.profile {
            command.env("CODEX_HOME", profile);
        }
        if self.planning && task.flow_mode != RunFlowMode::Run {
            command.env("INITIAL_AGENT_MODE", "read-only");
        }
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
    followups: VecDeque<String>,
    last_prompt: Option<String>,
    planning: bool,
}

impl<Input: AsyncWrite + Unpin, Output: AsyncRead + Unpin> Rpc<Input, Output> {
    fn new(input: Input, output: Output) -> Self {
        Self {
            input,
            output: BufReader::new(output),
            next_id: 0,
            session_id: None,
            permissions: None,
            followups: VecDeque::new(),
            last_prompt: None,
            planning: false,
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
        let mut pending = FuturesUnordered::<BoxFuture<'static, PendingReply>>::new();
        let mut pending_ids = std::collections::HashMap::new();
        let permissions = self
            .permissions
            .clone()
            .filter(|_| method == "session/prompt");
        loop {
            let remaining = MAX_FRAME + 1 - frame.len();
            let mut frame_reader = (&mut self.output).take(remaining as u64);
            let read = tokio::select! {
                biased;
                _ = cancelled(permissions.as_ref()) => {
                    drop(pending);
                    for (id, question) in pending_ids {
                        if question {
                            self.respond(id, json!({"action": "cancel"})).await?;
                        } else {
                            self.respond_permission(id, None).await?;
                        }
                    }
                    bail!("ACP prompt cancelled");
                }
                Some(reply) = pending.next(), if !pending.is_empty() => {
                    pending_ids.remove(&reply.id);
                    if let Some(note) = reply.note {
                        ensure!(self.followups.len() < 128, "ACP follow-up limit exceeded");
                        self.followups.push_back(note);
                    }
                    self.respond(reply.id, reply.result).await?;
                    continue;
                }
                read = frame_reader.read_until(b'\n', &mut frame) => read?,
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
                        !pending_ids.contains_key(incoming_id),
                        "duplicate pending ACP request id"
                    );
                    let params = &message["params"];
                    let live_port = permissions.clone().filter(|_| {
                        params["sessionId"]
                            .as_str()
                            .is_some_and(|id| self.session_id.as_deref() == Some(id))
                            && pending_ids.len() < MAX_PENDING_PERMISSIONS
                    });
                    let context = || ApprovalContext {
                        last_user_prompt: self.last_prompt.clone(),
                        agent_excerpt: progress
                            .as_deref()
                            .and_then(|progress| bounded(&progress.summary, 1024)),
                    };
                    match incoming_method {
                        "session/request_permission" => {
                            if let Some(port) = live_port
                                && !self.planning
                                && let Some((mut request, allowed, denied)) = permission(params)
                            {
                                request.details.context = Some(context());
                                let id = incoming_id.clone();
                                pending_ids.insert(id.clone(), false);
                                pending.push(async move {
                                    let reply = port.decide(request).await;
                                    let approve = reply.decision == ApprovalDecision::Approve && !port.is_cancelled();
                                    let option = if approve { Some(allowed) }
                                        else if port.interactive() && !port.is_cancelled() { denied }
                                        else { None };
                                    PendingReply { id, result: permission_result(option), note: (!approve && !port.is_cancelled()).then_some(reply.note).flatten() }
                                }.boxed());
                            } else {
                                self.respond_permission(incoming_id.clone(), None).await?;
                            }
                        }
                        "elicitation/create" => {
                            if let Some(port) = live_port.filter(PermissionPort::interactive)
                                && let Some(form) = Elicitation::parse(params)
                            {
                                let request = form.request(context());
                                let id = incoming_id.clone();
                                pending_ids.insert(id.clone(), true);
                                pending.push(async move {
                                    let reply = port.decide(request).await;
                                    let result = if port.is_cancelled() { json!({"action": "cancel"}) }
                                        else { form.response(reply) };
                                    PendingReply { id, result, note: None }
                                }.boxed());
                            } else {
                                self.respond(incoming_id.clone(), json!({"action": "decline"})).await?;
                            }
                        }
                        _ => self.send(json!({"jsonrpc":"2.0", "id":incoming_id, "error":{"code":-32601,"message":"Method not found"}})).await?,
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
                    if method == "session/prompt"
                        && let Some(reset) = usage_reset(&error["data"], SystemTime::now())
                    {
                        return Err(reset.into());
                    }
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
        self.respond(id, permission_result(option_id)).await
    }

    async fn respond(&mut self, id: Value, result: Value) -> Result<()> {
        self.send(json!({"jsonrpc":"2.0", "id":id, "result":result}))
            .await
    }

    async fn initialize(&mut self) -> Result<Value> {
        let client_capabilities = if self
            .permissions
            .as_ref()
            .is_some_and(PermissionPort::interactive)
        {
            json!({"elicitation":{"form":{}}})
        } else {
            json!({})
        };
        let result = self
            .request(
                "initialize",
                json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "clientCapabilities": client_capabilities,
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
        task: Task,
        events: Events,
        permissions: PermissionPort,
    ) -> Result<String> {
        self.permissions = Some(permissions.clone());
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
        self.execute_turns(task, events, permissions, session_id, &session)
            .await
    }
}

struct PendingReply {
    id: Value,
    result: Value,
    note: Option<String>,
}

fn permission_result(option_id: Option<String>) -> Value {
    let outcome = match option_id {
        Some(option_id) => json!({"outcome":"selected", "optionId":option_id}),
        None => json!({"outcome":"cancelled"}),
    };
    json!({"outcome": outcome})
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
