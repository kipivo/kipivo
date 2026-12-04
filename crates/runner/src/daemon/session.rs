mod commands;
mod delivery;

use super::{Daemon, IO_TIMEOUT};
use crate::{
    logging::Level,
    wire::{Capabilities, PROTOCOL_VERSION, RunnerMessage, ServerMessage, Welcome},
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

#[derive(Default)]
struct Delivery {
    cursor: u32,
    send_accepted: bool,
    send_outcome: bool,
}

type Deliveries = HashMap<String, Delivery>;

impl Daemon {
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
}

async fn send(
    socket: &mut WebSocketStream<impl AsyncRead + AsyncWrite + Unpin>,
    message: RunnerMessage,
) -> Result<()> {
    let text = serde_json::to_string(&message)?;
    tokio::time::timeout(IO_TIMEOUT, socket.send(Message::Text(text.into()))).await??;
    Ok(())
}
