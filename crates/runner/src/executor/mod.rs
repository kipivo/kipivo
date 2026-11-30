mod acp;
mod acp_interaction;
mod acp_permission;
mod codex;
pub(crate) mod codex_isolation;
mod input;
mod mock;
pub(crate) use input::{RunInput, RunInputPort};

use std::{future::Future, path::PathBuf, pin::Pin, sync::Arc};

use futures_util::future::join_all;
use serde::Serialize;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::{
    approvals::PermissionPort,
    process::ProcessError,
    spool::Events,
    wire::{ExecutorFeatures, RunFlowMode},
};

#[derive(Serialize)]
pub struct ExecutorProbe {
    pub program: &'static str,
    pub kind: &'static str,
    pub available: bool,
    pub version: Option<String>,
}

pub async fn probe_executors() -> Vec<ExecutorProbe> {
    let acp = join_all(
        acp::INSTALLED_ADAPTERS
            .iter()
            .copied()
            .map(|adapter| async move {
                let info = adapter.probe().await;
                ExecutorProbe {
                    program: adapter.program(),
                    kind: "ACP",
                    available: info.is_some(),
                    version: info
                        .as_ref()
                        .and_then(|info| info["agentInfo"]["version"].as_str())
                        .and_then(crate::probe::version_number),
                }
            }),
    );
    let cli = async {
        let available = codex::detect().await.is_some();
        let version = if available {
            crate::probe::command_version(codex::PROGRAM, &["--version"]).await
        } else {
            None
        };
        ExecutorProbe {
            program: codex::PROGRAM,
            kind: "CLI",
            available,
            version,
        }
    };
    let (mut adapters, cli) = tokio::join!(acp, cli);
    adapters.push(cli);
    adapters
}

pub(crate) struct Task {
    pub(crate) cwd: PathBuf,
    pub(crate) prompt: String,
    pub(crate) feedback: Option<String>,
    pub(crate) model: Option<String>,
    pub(crate) attachment_directory: Option<PathBuf>,
    pub(crate) profile: Option<PathBuf>,
    pub(crate) flow_mode: RunFlowMode,
    pub(crate) isolation_program: Option<PathBuf>,
    pub(crate) inputs: tokio::sync::mpsc::UnboundedReceiver<RunInput>,
}

impl Task {
    fn take_prompt(&mut self) -> String {
        let mut prompt = std::mem::take(&mut self.prompt);
        if let Some(feedback) = self.feedback.take() {
            prompt.push_str("\n\nReview feedback:\n");
            prompt.push_str(&feedback);
        }
        if let Some(directory) = self.attachment_directory.take() {
            prompt.push_str("\n\nRead-only user attachments for this task are available at:\n");
            prompt.push_str(&directory.to_string_lossy());
        }
        prompt
    }
}

pub(crate) type Execution = Pin<Box<dyn Future<Output = Result<String, ProcessError>> + Send>>;

pub(crate) trait AgentExecutor: Send + Sync {
    fn name(&self) -> &'static str;
    fn profile_agent(&self) -> Option<terminal::TerminalAgent> {
        None
    }
    fn isolation_program(&self) -> Option<PathBuf> {
        None
    }
    fn features(&self) -> ExecutorFeatures {
        ExecutorFeatures::default()
    }
    fn run(
        &self,
        task: Task,
        events: Events,
        permissions: PermissionPort,
        cancel: CancellationToken,
    ) -> Execution;
}

pub(crate) async fn available(
    selection: Option<String>,
) -> anyhow::Result<Vec<Arc<dyn AgentExecutor>>> {
    let selected = |name: &str| selection.as_deref().is_none_or(|value| value == name);
    let mut executors: Vec<Arc<dyn AgentExecutor>> = Vec::new();
    if selection.as_deref() == Some(mock::MockExecutor.name()) {
        executors.push(Arc::new(mock::MockExecutor));
    } else {
        for adapter in acp::INSTALLED_ADAPTERS {
            if selected(adapter.name())
                && let Some(adapter) = adapter.detect().await
            {
                executors.push(Arc::new(adapter));
            }
        }
        if selected(codex_isolation::EXECUTOR)
            && let Some(program) = codex_isolation::available().await
        {
            executors.push(Arc::new(codex::CodexExecutor::isolated(program)));
        }
        if selected(codex::PROGRAM)
            && !executors
                .iter()
                .any(|executor| executor.name() == codex::PROGRAM)
            && let Some(executor) = codex::detect().await
        {
            executors.push(Arc::new(executor));
        }
    }
    anyhow::ensure!(
        selection.is_none() || !executors.is_empty(),
        "requested executor is unavailable"
    );
    Ok(executors)
}

// Budget JSON-escaped UTF-8 bytes so control characters cannot expand a payload past 32 KB.
fn field(value: &str, budget: usize) -> String {
    let mut remaining = budget;
    let mut bounded = String::new();
    for ch in value.chars().filter(|ch| *ch != '\0') {
        let bytes = match ch {
            '"' | '\\' | '\n' | '\r' | '\t' | '\u{0008}' | '\u{000c}' => 2,
            '\u{0001}'..='\u{001f}' => 6,
            _ => ch.len_utf8(),
        };
        if bytes > remaining {
            break;
        }
        remaining -= bytes;
        bounded.push(ch);
    }
    bounded
}

fn text(events: &Events, thought: bool, text: &str) -> anyhow::Result<()> {
    let text = field(text, 31_900);
    if text.is_empty() {
        return Ok(());
    }
    let kind = if thought {
        "agent.thought"
    } else {
        "agent.message"
    };
    events.emit(kind, json!({"text": text}))
}

fn tool(
    events: &Events,
    finished: bool,
    id: &str,
    title: Option<&str>,
    status: Option<&str>,
    detail: Option<&str>,
) -> anyhow::Result<()> {
    let id = field(id, 512);
    if id.is_empty() {
        return Ok(());
    }
    let mut payload = serde_json::Map::from_iter([("toolCallId".into(), Value::String(id))]);
    for (key, value, maximum) in [
        ("title", title, 2048),
        ("status", status, 128),
        ("detail", detail, 29_000),
    ] {
        if let Some(value) = value {
            payload.insert(key.into(), Value::String(field(value, maximum)));
        }
    }
    let kind = if finished {
        "tool.completed"
    } else {
        "tool.started"
    };
    events.emit(kind, Value::Object(payload))
}

fn file(events: &Events, path: &str, operation: Option<&str>) -> anyhow::Result<()> {
    let path = field(path, 4096);
    if path.is_empty() {
        return Ok(());
    }
    let mut payload = json!({"path": path});
    if let Some(operation) = operation {
        payload["operation"] = Value::String(field(operation, 128));
    }
    events.emit("file.changed", payload)
}

pub(crate) mod terminal;
