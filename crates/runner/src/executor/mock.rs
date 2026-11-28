use super::{AgentExecutor, Task};
use crate::process::ProcessError;
use std::{future::Future, pin::Pin};
use tokio_util::sync::CancellationToken;

pub(super) struct MockExecutor;

impl AgentExecutor for MockExecutor {
    fn name(&self) -> &'static str {
        "mock"
    }

    fn run(
        &self,
        task: Task,
        _cancel: CancellationToken,
    ) -> Pin<Box<dyn Future<Output = Result<String, ProcessError>> + Send>> {
        Box::pin(async move {
            // Atomic replacement avoids following a symlink at the fixed mock output path.
            let (file, text, summary) = match task.feedback {
                Some(feedback) => ("kipivo-feedback.txt", feedback, "Applied review feedback"),
                None => ("kipivo-result.txt", task.prompt, "Applied task prompt"),
            };
            crate::state::atomic_write(&task.cwd.join(file), format!("{text}\n").as_bytes())
                .map_err(ProcessError::Io)?;
            Ok(summary.into())
        })
    }
}
