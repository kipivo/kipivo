use super::{AgentExecutor, Execution, Task, file, text, tool};
use crate::{
    process::{self, ProcessError},
    spool::Events,
};
use tokio_util::sync::CancellationToken;

pub(super) struct MockExecutor;

impl AgentExecutor for MockExecutor {
    fn name(&self) -> &'static str {
        "mock"
    }

    fn run(
        &self,
        task: Task,
        events: Events,
        _permissions: super::PermissionPort,
        cancel: CancellationToken,
    ) -> Execution {
        Box::pin(async move {
            let (path, body, summary) = match task.feedback {
                Some(feedback) => ("kipivo-feedback.txt", feedback, "Applied review feedback"),
                None => ("kipivo-result.txt", task.prompt, "Applied task prompt"),
            };
            text(
                &events,
                false,
                "I’ll record the requested change in the worktree.",
            )
            .map_err(ProcessError::Io)?;
            tool(
                &events,
                false,
                "mock-write",
                Some("Write result"),
                Some("in_progress"),
                None,
            )
            .map_err(ProcessError::Io)?;
            tokio::task::yield_now().await;
            if cancel.is_cancelled() {
                return Err(ProcessError::Cancelled);
            }
            // Atomic replacement avoids following a symlink at the fixed mock output path.
            let target = task.cwd.join(path);
            let operation = if target.exists() {
                "modified"
            } else {
                "created"
            };
            let content = format!("{body}\n");
            if process::sandbox_worktrees().is_some() {
                let mut write = process::command("/bin/sh", &task.cwd);
                write.args([
                    "-ec",
                    r#"tmp=$(mktemp .kipivo-mock.XXXXXXXX); trap 'rm -f -- "$tmp"' EXIT; cat > "$tmp"; mv -fT -- "$tmp" "$1""#,
                    "kipivo-mock",
                    path,
                ]);
                process::complete(
                    process::run(
                        write,
                        Some(content),
                        1024,
                        std::time::Duration::from_secs(5),
                        &cancel,
                    )
                    .await,
                )
                .map_err(ProcessError::Io)?;
            } else {
                crate::state::atomic_write(&target, content.as_bytes())
                    .map_err(ProcessError::Io)?;
            }
            tool(
                &events,
                true,
                "mock-write",
                Some("Write result"),
                Some("completed"),
                None,
            )
            .map_err(ProcessError::Io)?;
            file(&events, path, Some(operation)).map_err(ProcessError::Io)?;
            events
                .terminal
                .record("\u{1b}[32mMock wrote its result.\u{1b}[0m\n");
            text(&events, false, summary).map_err(ProcessError::Io)?;
            Ok(summary.into())
        })
    }
}
