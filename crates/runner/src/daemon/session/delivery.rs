use anyhow::Result;
use std::collections::HashSet;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_tungstenite::WebSocketStream;

use super::{Daemon, Deliveries, Delivery, send};
use crate::{
    daemon::Run,
    git::run_branch,
    spool::BATCH_SIZE,
    wire::{Progress, RunnerMessage},
};

const MAX_PROGRESS: usize = 256;

impl Daemon {
    pub(super) fn progress(&mut self) -> Vec<Progress> {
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

    pub(super) async fn flush_approvals(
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

    pub(super) fn resume(&self, deliveries: &mut Deliveries, progress: Progress) -> Result<()> {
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

    pub(super) async fn flush(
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

    pub(super) async fn flush_events(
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
