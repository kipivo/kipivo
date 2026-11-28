mod codex;
mod mock;

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use tokio_util::sync::CancellationToken;

use crate::process::ProcessError;

pub(crate) struct Task {
    pub(crate) cwd: PathBuf,
    pub(crate) prompt: String,
    pub(crate) feedback: Option<String>,
    pub(crate) model: Option<String>,
}

pub(crate) trait AgentExecutor: Send + Sync {
    fn name(&self) -> &'static str;
    fn run(
        &self,
        task: Task,
        cancel: CancellationToken,
    ) -> Pin<Box<dyn Future<Output = Result<String, ProcessError>> + Send>>;
}

pub(crate) async fn available(
    selection: Option<String>,
) -> anyhow::Result<Vec<std::sync::Arc<dyn AgentExecutor>>> {
    let mut executors: Vec<std::sync::Arc<dyn AgentExecutor>> = Vec::new();
    if selection.as_deref() == Some(mock::MockExecutor.name()) {
        executors.push(std::sync::Arc::new(mock::MockExecutor));
    } else if let Some(executor) = codex::detect().await
        && selection
            .as_deref()
            .is_none_or(|name| name == executor.name())
    {
        executors.push(std::sync::Arc::new(executor));
    }
    anyhow::ensure!(
        selection.is_none() || !executors.is_empty(),
        "requested executor is unavailable"
    );
    Ok(executors)
}
