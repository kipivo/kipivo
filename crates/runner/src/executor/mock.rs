use super::{
    AgentExecutor, Execution, RunInput, Task,
    acp_interaction::{interaction_request, plan_request},
    file, text, tool,
};
use crate::{
    approvals::{ApprovalDetails, PermissionPort},
    process::{self, ProcessError},
    spool::Events,
    wire::{
        ApprovalDecision, ApprovalKind, ApprovalOption, ApprovalQuestion, ApprovalReply,
        ExecutorFeatures, RunFlowMode,
    },
};
use tokio_util::sync::CancellationToken;

pub(super) struct MockExecutor;

impl AgentExecutor for MockExecutor {
    fn name(&self) -> &'static str {
        "mock"
    }

    fn features(&self) -> ExecutorFeatures {
        ExecutorFeatures {
            flow_modes: vec![
                RunFlowMode::Run,
                RunFlowMode::AnalyzeThenDo,
                RunFlowMode::WaitForGo,
            ],
            questions: Some(true),
            steer: Some(true),
            queue: Some(true),
        }
    }

    fn run(
        &self,
        mut task: Task,
        events: Events,
        permissions: PermissionPort,
        cancel: CancellationToken,
    ) -> Execution {
        Box::pin(async move {
            let mut messages = MockInputs::default();
            if task.flow_mode == RunFlowMode::AnalyzeThenDo {
                let reply = messages
                    .decision(
                        &mut task,
                        &permissions,
                        interaction_request(
                            ApprovalKind::AgentQuestion,
                            "agent.question",
                            ApprovalDetails {
                                questions: Some(vec![ApprovalQuestion {
                                    id: "scope".into(),
                                    prompt: "Which work should be included?".into(),
                                    options: vec![
                                        ApprovalOption {
                                            id: "docs".into(),
                                            label: "Documentation".into(),
                                            description: None,
                                            preview: None,
                                        },
                                        ApprovalOption {
                                            id: "tests".into(),
                                            label: "Tests".into(),
                                            description: None,
                                            preview: None,
                                        },
                                    ],
                                    multi_select: Some(true),
                                    allow_custom: None,
                                }]),
                                ..ApprovalDetails::default()
                            },
                        ),
                    )
                    .await;
                if let Some(answers) = reply.answers {
                    task.prompt.push_str(&format!(
                        "\n{}",
                        serde_json::to_string(&answers).map_err(|e| ProcessError::Io(e.into()))?
                    ));
                } else {
                    return Err(if cancel.is_cancelled() {
                        ProcessError::Cancelled
                    } else {
                        ProcessError::Io(anyhow::anyhow!("Question declined"))
                    });
                }
            }
            if task.flow_mode == RunFlowMode::WaitForGo {
                let mut plan = "## Proposed plan\n- Record the requested change.".to_owned();
                let mut approved = false;
                for _ in 0..16 {
                    let request = plan_request(&plan, &task.prompt).expect("nonempty mock plan");
                    let reply = messages.decision(&mut task, &permissions, request).await;
                    match (reply.decision, reply.note) {
                        (ApprovalDecision::Approve, note) => {
                            if let Some(note) = note {
                                task.prompt.push_str(&format!("\n{note}"));
                            }
                            approved = true;
                            break;
                        }
                        (_, Some(note)) => plan = format!("## Revised plan\n{note}"),
                        _ => break,
                    }
                }
                if !approved {
                    return Err(if cancel.is_cancelled() {
                        ProcessError::Cancelled
                    } else {
                        ProcessError::Io(anyhow::anyhow!("Planning closed without approval"))
                    });
                }
            }
            task.inputs.close();
            while let Ok(input) = task.inputs.try_recv() {
                messages.push(input);
            }
            let (path, mut body, summary) = match task.feedback {
                Some(feedback) => ("kipivo-feedback.txt", feedback, "Applied review feedback"),
                None => ("kipivo-result.txt", task.prompt, "Applied task prompt"),
            };
            text(
                &events,
                false,
                "I’ll record the requested change in the worktree.",
            )
            .map_err(ProcessError::Io)?;
            tool(
                &events,
                false,
                "mock-write",
                Some("Write result"),
                Some("in_progress"),
                None,
            )
            .map_err(ProcessError::Io)?;
            tokio::task::yield_now().await;
            if cancel.is_cancelled() {
                return Err(ProcessError::Cancelled);
            }
            // Atomic replacement avoids following a symlink at the fixed mock output path.
            let target = task.cwd.join(path);
            let operation = if target.exists() {
                "modified"
            } else {
                "created"
            };
            for directive in messages.steer.into_iter().chain(messages.queue) {
                body.push_str(&format!("\n{directive}"));
            }
            let content = format!("{body}\n");
            if process::sandbox_worktrees().is_some() {
                let mut write = process::command("/bin/sh", &task.cwd);
                write.args([
                    "-ec",
                    r#"tmp=$(mktemp .kipivo-mock.XXXXXXXX); trap 'rm -f -- "$tmp"' EXIT; cat > "$tmp"; mv -fT -- "$tmp" "$1""#,
                    "kipivo-mock",
                    path,
                ]);
                process::complete(
                    process::run(
                        write,
                        Some(content),
                        1024,
                        std::time::Duration::from_secs(5),
                        &cancel,
                    )
                    .await,
                )
                .map_err(ProcessError::Io)?;
            } else {
                crate::state::atomic_write(&target, content.as_bytes())
                    .map_err(ProcessError::Io)?;
            }
            tool(
                &events,
                true,
                "mock-write",
                Some("Write result"),
                Some("completed"),
                None,
            )
            .map_err(ProcessError::Io)?;
            file(&events, path, Some(operation)).map_err(ProcessError::Io)?;
            events
                .terminal
                .record("\u{1b}[32mMock wrote its result.\u{1b}[0m\n");
            text(&events, false, summary).map_err(ProcessError::Io)?;
            Ok(summary.into())
        })
    }
}

#[derive(Default)]
struct MockInputs {
    steer: Vec<String>,
    queue: Vec<String>,
}

impl MockInputs {
    fn push(&mut self, input: RunInput) {
        match input {
            RunInput::Steer(message) => self.steer.push(message),
            RunInput::Queue(message) => self.queue.push(message),
        }
    }

    async fn decision(
        &mut self,
        task: &mut Task,
        port: &PermissionPort,
        request: crate::approvals::PermissionRequest,
    ) -> ApprovalReply {
        let decision = port.decide(request);
        tokio::pin!(decision);
        loop {
            tokio::select! {
                biased;
                result = &mut decision => return result,
                Some(input) = task.inputs.recv() => self.push(input),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{approvals::Approvals, executor::RunInputPort, spool::Spool};
    use std::sync::{Arc, Mutex};
    use tokio::sync::Notify;

    #[tokio::test]
    async fn wait_for_go_revises_then_writes_with_steering_and_queued_input() -> anyhow::Result<()>
    {
        let temp = tempfile::tempdir()?;
        let events = Events {
            spool: Arc::new(Mutex::new(Spool::open(temp.path().join("events.jsonl"))?)),
            ready: Arc::new(Notify::new()),
            terminal: Default::default(),
        };
        let run_id = "018f47ca-d1b0-7ec0-81a2-111111111111";
        let approvals = Approvals::default();
        approvals.set_supported(true);
        approvals.set_interactive(true);
        let cancel = CancellationToken::new();
        let (mut input, inputs) = RunInputPort::channel(true, true);
        let task = Task {
            cwd: temp.path().into(),
            prompt: "Initial task".into(),
            feedback: None,
            model: None,
            attachment_directory: None,
            profile: None,
            isolation_program: None,
            flow_mode: RunFlowMode::WaitForGo,
            inputs,
        };
        let worker = tokio::spawn(MockExecutor.run(
            task,
            events,
            approvals.port(run_id.into(), cancel.clone()),
            cancel,
        ));
        let output = temp.path().join("kipivo-result.txt");
        approvals.ready.notified().await;
        assert!(!output.exists());
        let (first, _) = approvals.unsent(&mut Default::default()).pop().unwrap();
        assert!(input.accept("steer".into(), RunInput::Steer("Live steer".into())));
        assert!(input.accept("queue".into(), RunInput::Queue("Next turn".into())));
        assert!(approvals.decide(
            run_id,
            &first,
            ApprovalReply {
                decision: ApprovalDecision::Reject,
                note: Some("Add tests".into()),
                answers: None,
            }
        ));
        let (revised, request) = loop {
            approvals.ready.notified().await;
            if let Some(request) = approvals.unsent(&mut Default::default()).pop() {
                break request;
            }
        };
        assert!(!output.exists());
        assert!(
            serde_json::to_value(request)?["plan_markdown"]
                .as_str()
                .unwrap()
                .contains("Add tests")
        );
        assert!(approvals.decide(
            run_id,
            &revised,
            ApprovalReply {
                decision: ApprovalDecision::Approve,
                note: Some("Start with docs".into()),
                answers: None,
            }
        ));
        worker.await?.unwrap();
        assert_eq!(
            std::fs::read_to_string(output)?,
            "Initial task\nStart with docs\nLive steer\nNext turn\n"
        );
        Ok(())
    }
}
