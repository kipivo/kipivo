use anyhow::{Context, Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    net::TcpStream,
    signal::unix::{SignalKind, signal},
    sync::Notify,
    task::JoinHandle,
    time::{Instant, MissedTickBehavior},
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream,
    tungstenite::{
        Message,
        client::IntoClientRequest,
        http::{HeaderValue, header::AUTHORIZATION},
    },
};
use tokio_util::sync::CancellationToken;

use crate::approvals::Approvals;
use crate::executor::{self, AgentExecutor, Task};
use crate::git::{Checkout, run_branch};
use crate::job::{Job, Outcome};
use crate::spool::{BATCH_SIZE, Events, Spool};
use crate::state::{Home, atomic_write, runner_api_url};
use crate::wire::{
    Capabilities, ExecutionError, MergeError, PROTOCOL_VERSION, Progress, RunnerMessage,
    ServerMessage, Welcome, valid_id, valid_sha,
};

const IO_TIMEOUT: Duration = Duration::from_secs(10);
const HEARTBEAT: Duration = Duration::from_secs(15);
const MAX_PROGRESS: usize = 256;
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Serialize, Deserialize)]
struct Record {
    project: Option<String>,
    base_sha: Option<String>,
    subject: String,
    outcome: Option<Outcome>,
    #[serde(default)]
    cleanup: bool,
}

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

impl Run {
    fn open(directory: PathBuf, record: Record, ready: Arc<Notify>) -> Result<Self> {
        Ok(Self {
            events: Events {
                spool: Arc::new(Mutex::new(Spool::open(directory.join("events.jsonl"))?)),
                ready,
            },
            directory,
            record,
            worker: None,
        })
    }

    fn save(&self) -> Result<()> {
        atomic_write(
            &self.directory.join("run.json"),
            &serde_json::to_vec(&self.record)?,
        )
    }
}

#[derive(Default)]
struct Delivery {
    cursor: u32,
    send_accepted: bool,
    send_outcome: bool,
}

type Deliveries = HashMap<String, Delivery>;

struct Daemon {
    home: Home,
    runs: BTreeMap<String, Run>,
    executors: Vec<Arc<dyn AgentExecutor>>,
    next_review: usize,
    approvals: Approvals,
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
    let mut endpoint = runner_api_url(&credentials.api_url, docker_mock)?.join("/ws/runner")?;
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

impl Daemon {
    fn load(home: Home, executors: Vec<Arc<dyn AgentExecutor>>) -> Result<Self> {
        let root = home.0.join("runs");
        fs::create_dir_all(&root)?;
        let mut runs = BTreeMap::new();
        let ready = Arc::new(Notify::new());
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            let Some(id) = entry
                .file_name()
                .into_string()
                .ok()
                .filter(|id| valid_id(id))
            else {
                continue;
            };
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let path = entry.path();
            let text = match fs::read(path.join("run.json")) {
                Ok(text) => text,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
            };
            let mut record: Record = serde_json::from_slice(&text)?;
            if record.outcome.is_none() {
                record.outcome = Some(Outcome::failed(
                    ExecutionError::RunnerLost,
                    "Daemon stopped during execution".into(),
                ));
                record.cleanup = true;
            }
            let run = Run::open(path, record, ready.clone())?;
            run.save()?;
            runs.insert(id, run);
        }
        Ok(Self {
            home,
            runs,
            executors,
            next_review: 0,
            approvals: Approvals::default(),
            ready,
        })
    }

    fn progress(&mut self) -> Vec<Progress> {
        let live = self.runs.iter().filter(|(_, run)| run.worker.is_some());
        let mut runs = self
            .runs
            .iter()
            .filter(|(_, run)| run.worker.is_none())
            .collect::<Vec<_>>();
        if !runs.is_empty() {
            let offset = self.next_review % runs.len();
            runs.rotate_left(offset);
            self.next_review = offset + MAX_PROGRESS;
        }
        live.chain(runs)
            .take(MAX_PROGRESS)
            .map(|(id, run)| Progress {
                run_id: id.clone(),
                last_acked_seq: run.events.spool.lock().expect("event spool lock").acked(),
            })
            .collect()
    }

    async fn session(&mut self, socket: &mut Socket, stop: &CancellationToken) -> Result<()> {
        let hello = RunnerMessage::Hello {
            protocol_version: PROTOCOL_VERSION,
            runner_version: crate::version().into(),
            kind: (std::env::var("KIPIVO_RUNNER_KIND").as_deref() == Ok("sandbox"))
                .then_some(crate::wire::RunnerKind::Sandbox),
            capabilities: Capabilities {
                executors: self
                    .executors
                    .iter()
                    .map(|executor| executor.name().into())
                    .collect(),
                max_concurrency: 1,
                cleanup_push: Some(true),
                approval_requests: Some(true),
            },
            active_runs: self.progress(),
        };
        let advertised = match &hello {
            RunnerMessage::Hello { active_runs, .. } => active_runs.clone(),
            _ => unreachable!(),
        };
        send(socket, hello).await?;
        let frame = tokio::time::timeout(IO_TIMEOUT, socket.next())
            .await?
            .context("socket closed before welcome")??;
        let Message::Text(text) = frame else {
            bail!("expected welcome");
        };
        let ServerMessage::Welcome(Welcome::Accepted(welcome)) = serde_json::from_str(&text)?
        else {
            bail!("runner protocol was not accepted");
        };
        ensure!(
            welcome.ok && welcome.protocol_version == PROTOCOL_VERSION,
            "incompatible runner protocol"
        );
        let approval_enabled = welcome.approval_requests == Some(true);
        self.approvals.set_supported(approval_enabled);
        let mut sent_approvals = HashSet::new();
        let mut deliveries = Deliveries::new();
        for id in welcome.cleanup_run_ids {
            if advertised.iter().any(|progress| progress.run_id == id) {
                self.confirm_terminal(&id).await?;
            }
        }
        for progress in welcome.resume {
            if advertised.iter().any(|item| item.run_id == progress.run_id) {
                self.resume(&mut deliveries, progress)?;
            }
        }
        // A replay must follow run.accepted on the same connection.
        self.flush(socket, &mut deliveries).await?;
        if approval_enabled {
            self.flush_approvals(socket, &mut sent_approvals).await?;
        }
        eprintln!("Runner connected");
        let mut tick = tokio::time::interval(Duration::from_millis(100));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut heartbeats = tokio::time::interval_at(Instant::now() + HEARTBEAT, HEARTBEAT);
        heartbeats.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut last_pong = Instant::now();
        loop {
            tokio::select! {
                _ = stop.cancelled() => return Ok(()),
                _ = self.approvals.ready.notified(), if approval_enabled => {
                    self.flush_approvals(socket, &mut sent_approvals).await?;
                }
                _ = self.ready.notified() => {
                    for (id, delivery) in &mut deliveries {
                        if let Some(run) = self.runs.get(id) {
                            Self::flush_events(socket, id, run, delivery, true).await?;
                        }
                    }
                }
                _ = tick.tick() => {
                    for id in self.collect().await? {
                        if let Some(delivery) = deliveries.get_mut(&id) { delivery.send_outcome = true; }
                    }
                    self.flush(socket, &mut deliveries).await?;
                }
                _ = heartbeats.tick() => {
                    ensure!(last_pong.elapsed() < HEARTBEAT * 2, "heartbeat timed out");
                    send(socket, RunnerMessage::Ping).await?;
                }
                frame = socket.next() => {
                    match frame.context("runner socket closed")?? {
                        Message::Text(text) => {
                            match serde_json::from_str(&text)? {
                                ServerMessage::ApprovalDecision { run_id, request_id, decision } => {
                                    if approval_enabled && sent_approvals.contains(&request_id)
                                        && self.approvals.decide(&run_id, &request_id, decision)
                                    {
                                        sent_approvals.remove(&request_id);
                                    }
                                }
                                message => {
                                    if let ServerMessage::Pong = message { last_pong = Instant::now(); }
                                    self.receive(socket, &mut deliveries, message).await?;
                                }
                            }
                        }
                        Message::Ping(_) => tokio::time::timeout(IO_TIMEOUT, socket.flush()).await??,
                        Message::Close(_) => bail!("runner socket closed"),
                        _ => {}
                    }
                }
            }
        }
    }

    async fn flush_approvals(&self, socket: &mut Socket, sent: &mut HashSet<String>) -> Result<()> {
        for (id, message) in self.approvals.unsent(sent) {
            send(socket, message).await?;
            sent.insert(id);
        }
        Ok(())
    }

    fn resume(&self, deliveries: &mut Deliveries, progress: Progress) -> Result<()> {
        if let Some(run) = self.runs.get(&progress.run_id) {
            let mut spool = run.events.spool.lock().expect("event spool lock");
            spool.acknowledge(progress.last_acked_seq)?;
            deliveries.insert(
                progress.run_id,
                Delivery {
                    cursor: spool.acked(),
                    send_accepted: true,
                    send_outcome: true,
                },
            );
        }
        Ok(())
    }

    async fn receive(
        &mut self,
        socket: &mut Socket,
        deliveries: &mut Deliveries,
        message: ServerMessage,
    ) -> Result<()> {
        match message {
            ServerMessage::Start { ref run_id, .. } if self.runs.contains_key(run_id) => {
                let delivery = deliveries.entry(run_id.clone()).or_default();
                delivery.send_accepted = true;
                delivery.send_outcome = true;
            }
            start @ ServerMessage::Start { .. } => {
                let id = self.start(start).await?;
                deliveries.insert(
                    id,
                    Delivery {
                        send_accepted: true,
                        send_outcome: true,
                        ..Delivery::default()
                    },
                );
            }
            ServerMessage::Cancel { run_id } if valid_id(&run_id) => {
                self.cancel(&run_id).await?;
                deliveries.entry(run_id).or_default().send_outcome = true;
            }
            ServerMessage::Merge { run_id, head_sha }
                if valid_id(&run_id) && valid_sha(&head_sha) =>
            {
                let message = self.merge(&run_id, &head_sha).await?;
                send(socket, message).await?;
            }
            ServerMessage::Cleanup { run_id } => {
                self.confirm_terminal(&run_id).await?;
                deliveries.remove(&run_id);
            }
            ServerMessage::Ack { run_id, seq } => {
                if let Some(run) = self.runs.get(&run_id) {
                    run.events
                        .spool
                        .lock()
                        .expect("event spool lock")
                        .acknowledge(seq)?;
                }
            }
            ServerMessage::Ping => send(socket, RunnerMessage::Pong).await?,
            ServerMessage::Pong => {}
            _ => bail!("unexpected runner command"),
        }
        self.flush(socket, deliveries).await
    }

    async fn start(&mut self, message: ServerMessage) -> Result<String> {
        let ServerMessage::Start {
            run_id,
            project_id,
            prompt,
            feedback,
            executor,
            model,
            base_ref,
            parent_head_sha,
        } = message
        else {
            unreachable!()
        };
        ensure!(
            valid_id(&run_id) && valid_id(&project_id),
            "invalid run or project ID"
        );
        let executor = self
            .executors
            .iter()
            .find(|item| item.name() == executor)
            .cloned();
        let directory = self.home.0.join("runs").join(&run_id);
        fs::create_dir_all(&directory)?;
        let subject = prompt
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("Kipivo run")
            .chars()
            .take(200)
            .collect();
        let mut run = Run::open(
            directory,
            Record {
                project: Some(project_id.clone()),
                base_sha: None,
                subject,
                outcome: None,
                cleanup: false,
            },
            self.ready.clone(),
        )?;
        let prepared = async {
            let binding = self
                .home
                .bindings()?
                .remove(&project_id)
                .context("project is not linked locally")?;
            ensure!(
                base_ref == binding.default_branch,
                "project default branch does not match its binding"
            );
            let checkout = Checkout::resolve(&self.home, &binding, &project_id, &run_id).await?;
            let base = checkout.default_head().await?;
            Ok::<_, anyhow::Error>((checkout, base))
        }
        .await;
        match prepared {
            Ok((checkout, base_sha)) => {
                run.record.base_sha = Some(base_sha.clone());
                if let Some(executor) = executor {
                    run.save()?;
                    let task = Task {
                        cwd: checkout.worktree.clone(),
                        prompt,
                        feedback,
                        model,
                    };
                    let cancel = CancellationToken::new();
                    let job = Job {
                        checkout,
                        base_sha,
                        parent: parent_head_sha,
                        task,
                        executor,
                        events: run.events.clone(),
                        permissions: self.approvals.port(run_id.clone(), cancel.clone()),
                    };
                    let result = tokio::spawn(job.run(cancel.clone()));
                    run.worker = Some(Worker { cancel, result });
                } else {
                    run.record.outcome = Some(Outcome::failed(
                        ExecutionError::ExecutorFailed,
                        "Executor unavailable".into(),
                    ));
                }
            }
            Err(error) => {
                run.record.outcome = Some(Outcome::failed(
                    ExecutionError::BindingInvalid,
                    format!("{error:#}"),
                ));
            }
        }
        if run.worker.is_none() {
            run.save()?;
        }
        self.runs.insert(run_id.clone(), run);
        Ok(run_id)
    }

    async fn flush(&self, socket: &mut Socket, deliveries: &mut Deliveries) -> Result<()> {
        for (id, delivery) in deliveries {
            let Some(run) = self.runs.get(id) else {
                continue;
            };
            if delivery.send_accepted && run.record.project.is_some() {
                // M1 requires running -> failed even when binding validation could not resolve a SHA.
                send(
                    socket,
                    RunnerMessage::Accepted {
                        run_id: id.clone(),
                        branch: run_branch(id),
                        base_sha: run
                            .record
                            .base_sha
                            .clone()
                            .unwrap_or_else(|| "0".repeat(40)),
                    },
                )
                .await?;
            }
            delivery.send_accepted = false;
            Self::flush_events(socket, id, run, delivery, false).await?;
            if delivery.send_outcome
                && let Some(outcome) = &run.record.outcome
            {
                for message in outcome.messages(id) {
                    send(socket, message).await?;
                }
                delivery.send_outcome = false;
            }
        }
        Ok(())
    }

    async fn flush_events(
        socket: &mut Socket,
        id: &str,
        run: &Run,
        delivery: &mut Delivery,
        full_batches_only: bool,
    ) -> Result<()> {
        loop {
            let batch = run
                .events
                .spool
                .lock()
                .expect("event spool lock")
                .after(delivery.cursor);
            if full_batches_only && batch.len() < BATCH_SIZE {
                break;
            }
            let Some(last) = batch.last().map(|event| event.seq) else {
                break;
            };
            send(
                socket,
                RunnerMessage::Events {
                    run_id: id.into(),
                    events: batch,
                },
            )
            .await?;
            delivery.cursor = last;
        }
        Ok(())
    }

    async fn cancel(&mut self, id: &str) -> Result<()> {
        if let Some(run) = self.runs.get_mut(id) {
            if let Some(worker) = &run.worker {
                worker.cancel.cancel();
                return Ok(());
            }
            run.record.outcome = Some(Outcome::Cancelled);
            run.record.cleanup = true;
            run.save()?;
        } else {
            let directory = self.home.0.join("runs").join(id);
            fs::create_dir_all(&directory)?;
            let run = Run::open(
                directory,
                Record {
                    project: None,
                    base_sha: None,
                    subject: String::new(),
                    outcome: Some(Outcome::Cancelled),
                    cleanup: false,
                },
                self.ready.clone(),
            )?;
            run.save()?;
            self.runs.insert(id.into(), run);
        }
        self.clean_worktree(id).await;
        Ok(())
    }

    async fn merge(&mut self, id: &str, head: &str) -> Result<RunnerMessage> {
        let conflicted = |error_code| RunnerMessage::Conflict {
            run_id: id.into(),
            error_code,
        };
        let Some(run) = self.runs.get(id) else {
            return Ok(conflicted(MergeError::MergeConflict));
        };
        let summary = match &run.record.outcome {
            Some(Outcome::Merged {
                head: approved,
                sha,
            }) if approved == head => {
                return Ok(RunnerMessage::Merged {
                    run_id: id.into(),
                    merged_sha: sha.clone(),
                });
            }
            Some(Outcome::Ready {
                head: approved,
                summary,
                ..
            }) if approved == head => summary.clone(),
            _ => return Ok(conflicted(MergeError::MergeConflict)),
        };
        let checkout = match self.checkout(id).await {
            Ok(Some(checkout)) => checkout,
            _ => return Ok(conflicted(MergeError::MergeConflict)),
        };
        let sha = match checkout
            .squash(id, head, &run.record.subject, &summary)
            .await
        {
            Ok(sha) => sha,
            Err(code) => return Ok(conflicted(code)),
        };
        let run = self.runs.get_mut(id).expect("known run");
        run.record.outcome = Some(Outcome::Merged {
            head: head.into(),
            sha: sha.clone(),
        });
        run.record.cleanup = true;
        run.save()?;
        self.clean_worktree(id).await;
        Ok(RunnerMessage::Merged {
            run_id: id.into(),
            merged_sha: sha,
        })
    }

    async fn checkout(&self, id: &str) -> Result<Option<Checkout>> {
        let Some(project) = self.runs[id]
            .record
            .project
            .as_deref()
            .filter(|_| self.runs[id].record.base_sha.is_some())
        else {
            return Ok(None);
        };
        let binding = self
            .home
            .bindings()?
            .remove(project)
            .context("project is no longer linked")?;
        Ok(Some(
            Checkout::resolve(&self.home, &binding, project, id).await?,
        ))
    }

    async fn clean_worktree(&self, id: &str) -> bool {
        let result = async {
            if let Some(checkout) = self.checkout(id).await? {
                checkout.remove().await?;
            }
            Ok::<_, anyhow::Error>(())
        }
        .await;
        if let Err(error) = result {
            eprintln!("Worktree cleanup for {id} failed: {error:#}");
            return false;
        }
        true
    }

    async fn confirm_terminal(&mut self, id: &str) -> Result<()> {
        if let Some(worker) = self.runs.get_mut(id).and_then(|run| run.worker.take()) {
            worker.cancel.cancel();
            let _ = worker.result.await;
        }
        if self.runs.contains_key(id) && self.clean_worktree(id).await {
            let run = &self.runs[id];
            fs::remove_dir_all(&run.directory)?;
            self.runs.remove(id);
        }
        Ok(())
    }

    async fn collect(&mut self) -> Result<Vec<String>> {
        let finished = self
            .runs
            .iter()
            .filter_map(|(id, run)| {
                run.worker
                    .as_ref()
                    .filter(|worker| worker.result.is_finished())
                    .map(|_| id.clone())
            })
            .collect::<Vec<_>>();
        for id in &finished {
            self.finish_worker(id).await?;
        }
        Ok(finished)
    }

    async fn finish_worker(&mut self, id: &str) -> Result<()> {
        let run = self.runs.get_mut(id).expect("known run");
        let worker = run.worker.take().expect("active worker");
        let result = worker.result.await;
        let outcome = if worker.cancel.is_cancelled() {
            Outcome::Cancelled
        } else {
            result.unwrap_or_else(|_| {
                Outcome::failed(
                    ExecutionError::ExecutorFailed,
                    "Executor worker stopped unexpectedly".into(),
                )
            })
        };
        run.record.cleanup = !matches!(outcome, Outcome::Ready { .. });
        run.record.outcome = Some(outcome);
        run.save()?;
        if run.record.cleanup {
            self.clean_worktree(id).await;
        }
        Ok(())
    }

    async fn shutdown(&mut self) -> Result<()> {
        let mut workers = Vec::new();
        for (id, run) in &mut self.runs {
            if let Some(worker) = run.worker.take() {
                worker.cancel.cancel();
                workers.push((id.clone(), worker));
            }
        }
        for (id, worker) in workers {
            let _ = worker.result.await;
            let run = self.runs.get_mut(&id).expect("known run");
            run.record.outcome = Some(Outcome::failed(
                ExecutionError::RunnerLost,
                "Daemon stopped during execution".into(),
            ));
            run.record.cleanup = true;
            run.save()?;
            self.clean_worktree(&id).await;
        }
        Ok(())
    }
}

async fn send(socket: &mut Socket, message: RunnerMessage) -> Result<()> {
    let text = serde_json::to_string(&message)?;
    tokio::time::timeout(IO_TIMEOUT, socket.send(Message::Text(text.into()))).await??;
    Ok(())
}

#[cfg(test)]
#[path = "daemon_tests.rs"]
mod tests;
