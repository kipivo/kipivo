use anyhow::{Result, bail};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_tungstenite::WebSocketStream;

use super::{Daemon, Deliveries, Delivery, send};
use crate::{
    executor::RunInput,
    wire::{RunnerMessage, ServerMessage, valid_id, valid_sha},
};

impl Daemon {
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

    pub(super) async fn receive(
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
}
