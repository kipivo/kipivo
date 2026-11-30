use super::{AgentExecutor, Execution, Task, text};
use crate::process::{self, ProcessError};
use crate::spool::Events;
use std::{path::PathBuf, time::Duration};
use tokio_util::sync::CancellationToken;

pub(super) const PROGRAM: &str = "codex";
pub(super) struct CodexExecutor {
    isolated: Option<PathBuf>,
}

impl CodexExecutor {
    pub(super) fn isolated(program: PathBuf) -> Self {
        Self {
            isolated: Some(program),
        }
    }
}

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
        .then_some(CodexExecutor { isolated: None })
}

impl AgentExecutor for CodexExecutor {
    fn profile_agent(&self) -> Option<super::terminal::TerminalAgent> {
        Some(super::terminal::TerminalAgent::Codex)
    }

    fn name(&self) -> &'static str {
        if self.isolated.is_some() {
            super::codex_isolation::EXECUTOR
        } else {
            PROGRAM
        }
    }

    fn isolation_program(&self) -> Option<PathBuf> {
        self.isolated.clone()
    }

    fn run(
        &self,
        mut task: Task,
        events: Events,
        _permissions: super::PermissionPort,
        cancel: CancellationToken,
    ) -> Execution {
        Box::pin(async move {
            let mut command = if let Some(program) = &task.isolation_program {
                super::codex_isolation::sandbox_command(program, &task.cwd)
                    .map_err(ProcessError::Io)?
            } else {
                process::command(PROGRAM, &task.cwd)
            };
            if let Some(profile) = &task.profile {
                command.env("CODEX_HOME", profile);
            }
            if task.isolation_program.is_some() {
                super::codex_isolation::configure_agent(&mut command, &task.cwd)
                    .map_err(ProcessError::Io)?;
                command.args([
                    "-c",
                    "approval_policy=\"never\"",
                    "exec",
                    "--ignore-rules",
                    "--strict-config",
                ]);
            } else {
                command.args([
                    "-c",
                    "approval_policy=\"never\"",
                    "exec",
                    "--sandbox",
                    "workspace-write",
                ]);
            }
            command.args(["--ignore-user-config", "--ephemeral", "--json"]);
            if let Some(model) = &task.model {
                command.arg(format!("--model={model}"));
            }
            let prompt = task.take_prompt();
            command.arg("-");
            let output = process::run(
                command,
                Some(prompt),
                crate::attachments::MAX_FILE_BYTES as usize,
                crate::job::RUN_TIMEOUT,
                &cancel,
            )
            .await?;
            let summary = parse_output(&output.stdout, &events.terminal);
            if output.stdout_truncated {
                events.terminal.mark_truncated();
            }
            if !output.status.success() {
                return Err(ProcessError::Io(anyhow::anyhow!(
                    "Executor exited with {}",
                    output.status
                )));
            }
            if let Some(summary) = &summary {
                text(&events, false, summary).map_err(ProcessError::Io)?;
            }
            Ok(summary.unwrap_or_else(|| "Agent completed".into()))
        })
    }
}

fn parse_output(stdout: &str, terminal: &crate::terminal_log::TerminalLog) -> Option<String> {
    let mut summary = None;
    for line in stdout.lines() {
        let Ok(frame) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if frame["type"] != "item.completed" {
            continue;
        }
        let item = &frame["item"];
        match item["type"].as_str() {
            Some("command_execution") => {
                if let Some(output) = item["aggregated_output"].as_str() {
                    terminal.record(output);
                }
            }
            Some("agent_message") => {
                if let Some(text) = item["text"].as_str() {
                    summary = Some(text.to_owned());
                }
            }
            _ => {}
        }
    }
    summary
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal_log::TerminalLog;

    #[tokio::test]
    async fn publishes_only_terminal_output_from_completed_command_items() {
        let terminal = TerminalLog::default();
        let summary = parse_output(
            concat!(
                r#"{"type":"item.completed","item":{"type":"command_execution","command":"sensitive command","aggregated_output":"output text"}}"#,
                "\n",
                r#"{"type":"item.completed","item":{"type":"agent_message","text":"answer"}}"#,
                "\n",
                r#"{"type":"item.started","item":{"type":"command_execution","aggregated_output":"not finished"}}"#,
                "\n",
                r#"{"type":"error","message":"internal diagnostic"}"#,
            ),
            &terminal,
        );
        assert_eq!(summary.as_deref(), Some("answer"));
        let artifact = terminal
            .finish(
                "018f47ca-d1b0-7ec0-81a2-111111111111",
                None,
                tokio::time::Instant::now(),
                &CancellationToken::new(),
            )
            .await
            .unwrap();
        assert_eq!(artifact.content, "output text");
    }
}
