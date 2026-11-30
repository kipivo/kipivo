use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncWrite};

use super::{ApprovalDecision, Events, PermissionPort, Progress, Rpc, RunFlowMode, Task};
use crate::executor::acp_interaction::{UsageReset, bounded, plan_request, wait_for_reset};
use crate::executor::{RunInput, field};

impl<Input: AsyncWrite + Unpin, Output: AsyncRead + Unpin> Rpc<Input, Output> {
    pub(super) async fn execute_turns(
        mut self,
        mut task: Task,
        events: Events,
        permissions: PermissionPort,
        session_id: &str,
        session: &Value,
    ) -> Result<String> {
        let mut progress = Progress::new(task.cwd.clone(), events.clone());
        let original = task.take_prompt();
        let mut reset_used = false;
        let mut next = original.clone();
        if task.flow_mode != RunFlowMode::Run {
            ensure!(
                permissions.interactive(),
                "interactive approval capability unavailable"
            );
            let mode =
                PlanningMode::detect(session).context("read-only planning mode unavailable")?;
            self.planning = true;
            mode.set(&mut self, session_id, "read-only").await?;
            let mut review = format!("Analyze the following request. Remain in read-only planning mode and reply with a Markdown plan. Ask the user through form elicitation if clarification is needed.

{original}");
            for round in 0..16 {
                let plan = self
                    .turn(
                        session_id,
                        review,
                        &mut progress,
                        &events,
                        &permissions,
                        &mut reset_used,
                    )
                    .await?;
                if task.flow_mode == RunFlowMode::AnalyzeThenDo {
                    next = "Proceed with the analysis and any clarifications received. Implement the requested changes.".into();
                    break;
                }
                let request =
                    plan_request(&plan, &original).context("planning response was empty")?;
                let decision = permissions.decide(request).await;
                if decision.decision == ApprovalDecision::Approve {
                    next = "The user approved the plan. Implement the requested changes.".into();
                    if let Some(note) = decision.note {
                        next.push_str(&format!(
                            "

User note:
{note}"
                        ));
                    }
                    break;
                }
                let note = decision
                    .note
                    .context("Plan review ended without approval or feedback")?;
                ensure!(round < 15, "Plan revision limit exceeded");
                review = format!(
                    "Revise the plan in read-only mode using this feedback:

{note}"
                );
            }
            mode.set(&mut self, session_id, "workspace-write").await?;
            self.planning = false;
        }
        loop {
            let summary = self
                .turn(
                    session_id,
                    next,
                    &mut progress,
                    &events,
                    &permissions,
                    &mut reset_used,
                )
                .await?;
            if let Some(message) = self.followups.pop_front() {
                next = format!(
                    "The user rejected the earlier permission request and supplied this feedback:

{message}"
                );
                continue;
            }
            let input = task.inputs.try_recv().ok().or_else(|| {
                task.inputs.close();
                task.inputs.try_recv().ok()
            });
            if let Some(RunInput::Queue(message)) = input {
                next = message;
                continue;
            }
            return Ok(if summary.trim().is_empty() {
                "Agent completed".into()
            } else {
                summary
            });
        }
    }

    async fn turn(
        &mut self,
        session_id: &str,
        prompt: String,
        progress: &mut Progress,
        events: &Events,
        permissions: &PermissionPort,
        reset_used: &mut bool,
    ) -> Result<String> {
        self.last_prompt = bounded(&prompt, 1024);
        progress.summary.clear();
        let params = json!({"sessionId":session_id, "prompt":[{"type":"text","text":prompt}]});
        let result = match self
            .request("session/prompt", params.clone(), Some(progress))
            .await
        {
            Err(error) if !*reset_used && error.is::<UsageReset>() => {
                *reset_used = true;
                let delay = error.downcast::<UsageReset>()?.0;
                wait_for_reset(events, delay, permissions.cancellation()).await?;
                progress.summary.clear();
                self.request("session/prompt", params, Some(progress))
                    .await?
            }
            other => other?,
        };
        let stop = result["stopReason"]
            .as_str()
            .context("ACP prompt response lacks a stop reason")?;
        ensure!(
            stop == "end_turn",
            "ACP turn ended with {}",
            field(stop, 128)
        );
        Ok(progress.summary.clone())
    }
}

pub(super) enum PlanningMode {
    Legacy,
    Configuration(String),
}

impl PlanningMode {
    pub(super) fn detect(session: &Value) -> Option<Self> {
        let complete = |modes: &Value| {
            modes.as_array().is_some_and(|modes| {
                ["read-only", "workspace-write"].iter().all(|mode| {
                    modes
                        .iter()
                        .any(|entry| entry["id"] == *mode || entry["value"] == *mode)
                })
            })
        };
        if let Some(options) = session["configOptions"].as_array()
            && let Some(mode) = options
                .iter()
                .find(|option| option["category"] == "mode" && complete(&option["options"]))
            && let Some(id) = mode["id"].as_str()
        {
            return Some(Self::Configuration(id.into()));
        }
        complete(&session["modes"]["availableModes"]).then_some(Self::Legacy)
    }

    pub(super) async fn set<Input: AsyncWrite + Unpin, Output: AsyncRead + Unpin>(
        &self,
        rpc: &mut Rpc<Input, Output>,
        session_id: &str,
        mode: &str,
    ) -> Result<()> {
        match self {
            Self::Legacy => {
                rpc.request(
                    "session/set_mode",
                    json!({"sessionId":session_id,"modeId":mode}),
                    None,
                )
                .await?;
            }
            Self::Configuration(id) => {
                let result = rpc
                    .request(
                        "session/set_config_option",
                        json!({"sessionId":session_id,"configId":id,"value":mode}),
                        None,
                    )
                    .await?;
                ensure!(
                    result["configOptions"]
                        .as_array()
                        .is_some_and(|options| options
                            .iter()
                            .any(|option| option["id"] == id.as_str()
                                && option["currentValue"] == mode)),
                    "ACP did not confirm the selected mode"
                );
            }
        }
        Ok(())
    }
}
