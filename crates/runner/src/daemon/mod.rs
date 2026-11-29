mod handlers;
mod session;
mod store;

use anyhow::{Context, Result, bail};
use std::{collections::BTreeMap, path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    signal::unix::{SignalKind, signal},
    sync::Notify,
    task::JoinHandle,
};
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest,
    http::{HeaderValue, header::AUTHORIZATION},
};
use tokio_util::sync::CancellationToken;

use crate::{
    api_url::runner_api_url,
    approvals::Approvals,
    attachments::AttachmentClient,
    executor::{self, AgentExecutor},
    job::Outcome,
    spool::Events,
    state::Home,
};
use store::Record;

const IO_TIMEOUT: Duration = Duration::from_secs(10);

struct Worker {
    cancel: CancellationToken,
    result: JoinHandle<Outcome>,
}

struct Run {
    directory: PathBuf,
    record: Record,
    events: Events,
    worker: Option<Worker>,
}

struct Daemon {
    home: Home,
    runs: BTreeMap<String, Run>,
    executors: Vec<Arc<dyn AgentExecutor>>,
    next_review: usize,
    approvals: Approvals,
    attachments: Option<AttachmentClient>,
    ready: Arc<Notify>,
}

pub async fn run_daemon(home: Home, executor: Option<String>) -> Result<()> {
    crate::process::configure_sandbox_worker()?;
    let _lock = home
        .daemon_lock()?
        .context("a Kipivo daemon is already running")?;
    let credentials = home.credentials()?.context("run kipivo login first")?;
    let docker_mock = executor.as_deref() == Some("mock")
        && crate::process::sandbox_worktrees().is_some()
        && std::env::var("KIPIVO_SANDBOX_ALLOW_HOST_HTTP").as_deref() == Ok("1");
    let origin = runner_api_url(&credentials.api_url, docker_mock)?;
    let mut endpoint = origin.join("/ws/runner")?;
    let scheme = if endpoint.scheme() == "https" {
        "wss"
    } else {
        "ws"
    };
    endpoint
        .set_scheme(scheme)
        .map_err(|_| anyhow::anyhow!("invalid runner endpoint"))?;
    let mut authorization = HeaderValue::from_str(&format!("Bearer {}", credentials.runner_token))
        .map_err(|_| anyhow::anyhow!("invalid runner token"))?;
    authorization.set_sensitive(true);

    let stop = CancellationToken::new();
    let shutdown = stop.clone();
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    tokio::spawn(async move {
        tokio::select! { _ = terminate.recv() => {}, _ = interrupt.recv() => {} }
        shutdown.cancel();
    });

    let mut daemon = Daemon::load(home, executor::available(executor).await?)?;
    daemon.attachments = Some(AttachmentClient::new(origin, authorization.clone())?);
    let mut retry = Duration::from_millis(250);
    while !stop.is_cancelled() {
        daemon.collect().await?;
        let mut request = endpoint.as_str().into_client_request()?;
        request
            .headers_mut()
            .insert(AUTHORIZATION, authorization.clone());
        let socket = tokio::select! {
            _ = stop.cancelled() => break,
            result = tokio::time::timeout(IO_TIMEOUT, tokio_tungstenite::connect_async(request)) => result,
        };
        match socket {
            Ok(Ok((mut socket, _))) => match daemon.session(&mut socket, &stop).await {
                Ok(()) => {
                    let _ = tokio::time::timeout(IO_TIMEOUT, socket.close(None)).await;
                    retry = Duration::from_millis(250);
                    continue;
                }
                Err(error) => eprintln!("Runner connection ended: {error}"),
            },
            Ok(Err(tokio_tungstenite::tungstenite::Error::Http(response)))
                if response.status().as_u16() == 401 =>
            {
                daemon.shutdown().await?;
                bail!("runner credentials were rejected; run kipivo login again");
            }
            Ok(Err(error)) => eprintln!("Runner connection failed: {error}"),
            Err(_) => eprintln!("Runner connection timed out"),
        }
        tokio::select! { _ = stop.cancelled() => break, _ = tokio::time::sleep(retry) => {} }
        retry = (retry * 2).min(Duration::from_secs(15));
    }
    daemon.shutdown().await
}

#[cfg(test)]
mod tests;
