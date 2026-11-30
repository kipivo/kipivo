use super::{AgentExecutor, Execution, Task, text};
use crate::process::{self, ProcessError};
use crate::spool::Events;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

pub(super) const PROGRAM: &str = "codex";
pub(super) struct CodexExecutor;

pub(super) async fn detect() -> Option<CodexExecutor> {
    let cwd = std::env::current_dir().ok()?;
    let mut command = process::command(PROGRAM, &cwd);
    command.args(["exec", "--help"]);
    let output = process::complete(
        process::run(
            command,
            None,
            32 * 1024,
            Duration::from_secs(5),
            &CancellationToken::new(),
        )
        .await,
    )
    .ok()?;
    ["--sandbox", "--ephemeral", "--json", "--ignore-user-config"]
        .iter()
        .all(|option| output.stdout.contains(option))
        .then_some(CodexExecutor)
}

impl AgentExecutor for CodexExecutor {
    fn name(&self) -> &'static str {
        PROGRAM
    }

    fn run(
        &self,
        mut task: Task,
        events: Events,
        _permissions: super::PermissionPort,
        cancel: CancellationToken,
    ) -> Execution {
        Box::pin(async move {
            let mut command = process::command(PROGRAM, &task.cwd);
            command.args([
                "-c",
                "approval_policy=\"never\"",
                "exec",
                "--sandbox",
                "workspace-write",
                "--ignore-user-config",
                "--ephemeral",
                "--json",
            ]);
            if let Some(model) = &task.model {
                command.arg(format!("--model={model}"));
            }
            let prompt = task.take_prompt();
            command.arg("-");
            let output = process::run(
                command,
                Some(prompt),
                128 * 1024,
                crate::job::RUN_TIMEOUT,
                &cancel,
            )
            .await?;
            let output = process::complete(Ok(output)).map_err(ProcessError::Io)?;
            let summary = output
                .stdout
                .lines()
                .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
                .filter(|event| {
                    event["type"] == "item.completed" && event["item"]["type"] == "agent_message"
                })
                .filter_map(|event| event["item"]["text"].as_str().map(str::to_owned))
                .next_back();
            if let Some(summary) = &summary {
                text(&events, false, summary).map_err(ProcessError::Io)?;
            }
            Ok(summary.unwrap_or_else(|| "Agent completed".into()))
        })
    }
}
