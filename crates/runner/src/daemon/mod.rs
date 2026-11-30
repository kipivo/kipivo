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
    logging::{Level, Logger},
    spool::Events,
    state::Home,
};
use store::Record;

const IO_TIMEOUT: Duration = Duration::from_secs(10);

struct Worker {
    cancel: CancellationToken,
    result: JoinHandle<Outcome>,
    inputs: crate::executor::RunInputPort,
}

struct Run {
    directory: PathBuf,
    record: Record,
    events: Events,
    worker: Option<Worker>,
}

struct Daemon {
    home: Home,
    labels: Vec<String>,
    log: Arc<Logger>,
    runs: BTreeMap<String, Run>,
    executors: Vec<Arc<dyn AgentExecutor>>,
    next_review: usize,
    approvals: Approvals,
    attachments: Option<AttachmentClient>,
    ready: Arc<Notify>,
}

pub async fn run_daemon(home: Home, executor: Option<String>) -> Result<()> {
    run_daemon_with_labels(home, executor, Vec::new()).await
}

pub async fn run_daemon_with_labels(
    home: Home,
    executor: Option<String>,
    mut labels: Vec<String>,
) -> Result<()> {
    if labels.is_empty() {
        labels = home.labels()?;
    }
    anyhow::ensure!(
        crate::wire::valid_runner_labels(&labels),
        "invalid runner labels"
    );
    labels.sort_unstable();
    labels.dedup();
    let _lock = home
        .daemon_lock()
        .map_err(|_| anyhow::anyhow!("Could not open the daemon lock"))?
        .context("a Kipivo daemon is already running")?;
    let mut log = Logger::new(&home);
    log.emit(Level::Info, "daemon", "Daemon starting", None);
    log.emit(Level::Info, "daemon", "Single-instance lock acquired", None);
    startup(
        &log,
        "Invalid sandbox worker configuration",
        crate::process::configure_sandbox_worker(),
    )?;
    let credentials = startup(
        &log,
        "Could not load local enrollment. Run kipivo login.",
        home.credentials()
            .and_then(|credentials| credentials.context("missing enrollment")),
    )?;
    log.set_token(credentials.runner_token.clone());
    let log = Arc::new(log);
    let docker_mock = executor.as_deref() == Some("mock")
        && crate::process::sandbox_worktrees().is_some()
        && std::env::var("KIPIVO_SANDBOX_ALLOW_HOST_HTTP").as_deref() == Ok("1");
    let origin = startup(
        &log,
        "Invalid control plane origin",
        runner_api_url(&credentials.api_url, docker_mock),
    )?;
    let mut endpoint = origin
        .join("/ws/runner")
        .context("Could not construct the runner endpoint")?;
    let scheme = if endpoint.scheme() == "https" {
        "wss"
    } else {
        "ws"
    };
    endpoint
        .set_scheme(scheme)
        .map_err(|_| anyhow::anyhow!("invalid runner endpoint"))?;
    let mut authorization = startup(
        &log,
        "Invalid local enrollment token",
        HeaderValue::from_str(&format!("Bearer {}", credentials.runner_token)),
    )?;
    authorization.set_sensitive(true);

    let stop = CancellationToken::new();
    let shutdown = stop.clone();
    let mut terminate = startup(
        &log,
        "Could not register the termination signal",
        signal(SignalKind::terminate()),
    )?;
    let mut interrupt = startup(
        &log,
        "Could not register the interrupt signal",
        signal(SignalKind::interrupt()),
    )?;
    tokio::spawn(async move {
        tokio::select! { _ = terminate.recv() => {}, _ = interrupt.recv() => {} }
        shutdown.cancel();
    });

    let executors = startup(
        &log,
        "Requested executor is unavailable",
        executor::available(executor).await,
    )?;
    let mut daemon = startup(
        &log,
        "Could not load local run state",
        Daemon::load(home, executors, log.clone()),
    )?;
    daemon.labels = labels;
    daemon.attachments = Some(startup(
        &log,
        "Could not initialize attachment transport",
        AttachmentClient::new(origin, authorization.clone()),
    )?);
    log.emit(
        Level::Info,
        "executor",
        &format!("Available executors: {}", daemon.executors.len()),
        None,
    );
    let mut attempted = false;
    let mut retry = Duration::from_millis(250);
    while !stop.is_cancelled() {
        startup(
            &log,
            "Could not persist a completed run",
            daemon.collect().await,
        )?;
        let mut request = startup(
            &log,
            "Could not construct the WebSocket request",
            endpoint.as_str().into_client_request(),
        )?;
        log.emit(
            Level::Info,
            "websocket",
            if attempted {
                "Reconnecting to the control plane"
            } else {
                "Connecting to the control plane"
            },
            None,
        );
        attempted = true;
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
                    log.emit(Level::Info, "websocket", "WebSocket closed", None);
                    retry = Duration::from_millis(250);
                    continue;
                }
                Err(error) => log.emit(Level::Warn, "websocket", session_failure(&error), None),
            },
            Ok(Err(tokio_tungstenite::tungstenite::Error::Http(response)))
                if response.status().as_u16() == 401 =>
            {
                log.emit(
                    Level::Error,
                    "websocket",
                    "Control plane rejected enrollment (HTTP 401)",
                    None,
                );
                startup(
                    &log,
                    "Could not persist shutdown state",
                    daemon.shutdown().await,
                )?;
                bail!("runner credentials were rejected; run kipivo login again");
            }
            Ok(Err(error)) => log.emit(Level::Warn, "websocket", &connection_failure(&error), None),
            Err(_) => log.emit(
                Level::Warn,
                "websocket",
                "Runner connection timed out",
                None,
            ),
        }
        tokio::select! { _ = stop.cancelled() => break, _ = tokio::time::sleep(retry) => {} }
        retry = (retry * 2).min(Duration::from_secs(15));
    }
    startup(
        &log,
        "Could not persist shutdown state",
        daemon.shutdown().await,
    )?;
    log.emit(Level::Info, "daemon", "Daemon stopped", None);
    Ok(())
}

fn startup<T, E>(
    log: &Logger,
    message: &'static str,
    result: std::result::Result<T, E>,
) -> Result<T> {
    result.map_err(|_| {
        log.emit(Level::Error, "daemon", message, None);
        anyhow::anyhow!(message)
    })
}

fn connection_failure(error: &tokio_tungstenite::tungstenite::Error) -> String {
    use tokio_tungstenite::tungstenite::Error;
    match error {
        Error::Http(response) => format!(
            "WebSocket upgrade rejected (HTTP {})",
            response.status().as_u16()
        ),
        Error::Tls(_) => "WebSocket TLS negotiation failed".into(),
        Error::Io(_) => "WebSocket network connection failed".into(),
        _ => "WebSocket upgrade failed".into(),
    }
}

fn session_failure(error: &anyhow::Error) -> &'static str {
    if error.is::<serde_json::Error>() {
        "WebSocket disconnected after an invalid protocol message"
    } else if error.is::<tokio::time::error::Elapsed>() {
        "WebSocket disconnected after an I/O timeout"
    } else {
        "WebSocket disconnected"
    }
}

#[cfg(test)]
mod tests;
