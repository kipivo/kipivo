use super::{Daemon, IO_TIMEOUT, Run};
use crate::{
    executor::RunInput,
    git::run_branch,
    logging::Level,
    spool::BATCH_SIZE,
    wire::{
        Capabilities, PROTOCOL_VERSION, Progress, RunnerMessage, ServerMessage, Welcome, valid_id,
        valid_sha,
    },
};
use anyhow::{Context, Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    time::{Instant, MissedTickBehavior},
};
use tokio_tungstenite::{WebSocketStream, tungstenite::Message};
use tokio_util::sync::CancellationToken;

const HEARTBEAT: Duration = Duration::from_secs(15);
const MAX_PROGRESS: usize = 256;

#[derive(Default)]
struct Delivery {
    cursor: u32,
    send_accepted: bool,
    send_outcome: bool,
}

type Deliveries = HashMap<String, Delivery>;

impl Daemon {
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

    pub(super) async fn session(
        &mut self,
        socket: &mut WebSocketStream<impl AsyncRead + AsyncWrite + Unpin>,
        stop: &CancellationToken,
    ) -> Result<()> {
        let features: std::collections::BTreeMap<_, _> = self
            .executors
            .iter()
            .map(|executor| (executor.name().into(), executor.features()))
            .collect();
        let run_steer = features
            .values()
            .any(|feature| feature.steer == Some(true) || feature.queue == Some(true));
        let discovered = crate::terminal_profiles(&self.home).unwrap_or_default();
        let executor_profiles: std::collections::BTreeMap<_, _> = self
            .executors
            .iter()
            .filter_map(|executor| {
                let profiles = discovered.get(executor.profile_agent()?.label())?;
                (!profiles.is_empty()).then(|| {
                    (
                        executor.name().into(),
                        profiles.iter().take(32).cloned().collect(),
                    )
                })
            })
            .collect();
        let isolated: Vec<_> = self
            .executors
            .iter()
            .filter(|executor| executor.isolation_program().is_some())
            .map(|executor| executor.name().into())
            .collect();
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
                labels: (!self.labels.is_empty()).then(|| self.labels.clone()),
                cleanup_push: Some(true),
                approval_requests: Some(true),
                attachment_pull: self.attachments.as_ref().map(|_| true),
                checkpoints: Some(true),
                merge_strategies: Some(true),
                run_evidence: Some(true),
                changed_files: Some(true),
                interactive_prompts: Some(true),
                run_steer: run_steer.then_some(true),
                executor_features: Some(features),
                executor_profiles: (!executor_profiles.is_empty()).then_some(executor_profiles),
                webhook_isolation: (!isolated.is_empty()).then_some(isolated),
            },
            active_runs: self.progress(),
        };
        let advertised = match &hello {
            RunnerMessage::Hello { active_runs, .. } => active_runs.clone(),
            _ => unreachable!(),
        };
        self.log.emit(
            Level::Info,
            "protocol",
            &format!("Sending hello for protocol {PROTOCOL_VERSION}"),
            None,
        );
        send(socket, hello).await?;
        let frame = tokio::time::timeout(IO_TIMEOUT, socket.next())
            .await?
            .context("socket closed before welcome")??;
        let Message::Text(text) = frame else {
            self.log
                .emit(Level::Warn, "protocol", "Expected a welcome message", None);
            bail!("expected welcome");
        };
        let ServerMessage::Welcome(Welcome::Accepted(welcome)) = serde_json::from_str(&text)?
        else {
            self.log.emit(
                Level::Warn,
                "protocol",
                "Control plane rejected the hello negotiation",
                None,
            );
            bail!("runner protocol was not accepted");
        };
        if !welcome.ok || welcome.protocol_version != PROTOCOL_VERSION {
            self.log.emit(
                Level::Warn,
                "protocol",
                "Incompatible runner protocol in welcome",
                None,
            );
        }
        ensure!(
            welcome.ok && welcome.protocol_version == PROTOCOL_VERSION,
            "incompatible runner protocol"
        );
        let approval_enabled = welcome.approval_requests == Some(true);
        self.log.emit(
            Level::Info,
            "protocol",
            &format!("Welcome accepted for protocol {PROTOCOL_VERSION}"),
            None,
        );
        self.approvals.set_supported(approval_enabled);
        self.approvals
            .set_interactive(welcome.interactive_prompts == Some(true));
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
        self.log
            .emit(Level::Info, "websocket", "Runner connected", None);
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
                                ServerMessage::ApprovalDecision { run_id, request_id, decision, note, answers } => {
                                    if approval_enabled && sent_approvals.contains(&request_id)
                                        && self.approvals.decide(&run_id, &request_id, crate::wire::ApprovalReply { decision, note, answers })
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

    async fn accept_input(
        &mut self,
        socket: &mut WebSocketStream<impl AsyncRead + AsyncWrite + Unpin>,
        run_id: String,
        input_id: String,
        input: RunInput,
    ) -> Result<()> {
        if let Some(worker) = self
            .runs
            .get_mut(&run_id)
            .and_then(|run| run.worker.as_mut())
            && !worker.cancel.is_cancelled()
            && worker.inputs.accept(input_id.clone(), input)
        {
            send(socket, RunnerMessage::InputReceived { run_id, input_id }).await?;
        }
        Ok(())
    }

    async fn flush_approvals(
        &self,
        socket: &mut WebSocketStream<impl AsyncRead + AsyncWrite + Unpin>,
        sent: &mut HashSet<String>,
    ) -> Result<()> {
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
        socket: &mut WebSocketStream<impl AsyncRead + AsyncWrite + Unpin>,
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
            ServerMessage::Steer {
                run_id,
                steer_id,
                message,
            } => {
                self.accept_input(socket, run_id, steer_id, RunInput::Steer(message))
                    .await?;
            }
            ServerMessage::Queue {
                run_id,
                queue_id,
                message,
            } => {
                self.accept_input(socket, run_id, queue_id, RunInput::Queue(message))
                    .await?;
            }
            ServerMessage::Cancel { run_id } if valid_id(&run_id) => {
                self.cancel(&run_id).await?;
                deliveries.entry(run_id).or_default().send_outcome = true;
            }
            ServerMessage::Merge {
                run_id,
                head_sha,
                strategy,
            } if valid_id(&run_id) && valid_sha(&head_sha) => {
                let message = self
                    .merge(&run_id, &head_sha, strategy.unwrap_or_default())
                    .await?;
                send(socket, message).await?;
            }
            ServerMessage::RestoreCheckpoint { run_id, target_sha } => {
                let message =
                    match crate::git::restore_checkpoint(&self.home, &run_id, &target_sha).await {
                        Ok(branch) => RunnerMessage::CheckpointRestored {
                            run_id,
                            restored_sha: target_sha,
                            branch,
                        },
                        Err(error_code) => RunnerMessage::CheckpointFailed { run_id, error_code },
                    };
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

    async fn flush(
        &self,
        socket: &mut WebSocketStream<impl AsyncRead + AsyncWrite + Unpin>,
        deliveries: &mut Deliveries,
    ) -> Result<()> {
        for (id, delivery) in deliveries {
            let Some(run) = self.runs.get(id) else {
                continue;
            };
            if delivery.send_accepted && run.record.project.is_some() {
                let (branch, base_sha) = match run.record.project_kind {
                    crate::state::ProjectKind::Git => (
                        Some(run_branch(id)),
                        Some(
                            run.record
                                .base_sha
                                .clone()
                                .unwrap_or_else(|| "0".repeat(40)),
                        ),
                    ),
                    crate::state::ProjectKind::Directory => (None, None),
                };
                send(
                    socket,
                    RunnerMessage::Accepted {
                        run_id: id.clone(),
                        branch,
                        base_sha,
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
        socket: &mut WebSocketStream<impl AsyncRead + AsyncWrite + Unpin>,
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
}

async fn send(
    socket: &mut WebSocketStream<impl AsyncRead + AsyncWrite + Unpin>,
    message: RunnerMessage,
) -> Result<()> {
    let text = serde_json::to_string(&message)?;
    tokio::time::timeout(IO_TIMEOUT, socket.send(Message::Text(text.into()))).await??;
    Ok(())
}
