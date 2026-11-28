use super::{AgentExecutor, Task};
use crate::process::{self, ProcessError};
use std::{future::Future, pin::Pin, time::Duration};
use tokio_util::sync::CancellationToken;

const PROGRAM: &str = "codex";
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
        task: Task,
        cancel: CancellationToken,
    ) -> Pin<Box<dyn Future<Output = Result<String, ProcessError>> + Send>> {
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
            if let Some(model) = task.model {
                command.arg(format!("--model={model}"));
            }
            let mut prompt = task.prompt;
            if let Some(feedback) = task.feedback {
                prompt.push_str("\n\nReview feedback:\n");
                prompt.push_str(&feedback);
            }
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
            Ok(summary.unwrap_or_else(|| "Agent completed".into()))
        })
    }
}
