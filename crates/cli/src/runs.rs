use anyhow::{Context, Result, ensure};
use clap::{Subcommand, ValueEnum};
use kipivo_runner::{
    Home,
    wire::{valid_id, valid_sha},
};
use serde_json::{Value, json};

mod dispatch;
mod progress;
pub use dispatch::RunArgs;
pub use progress::watch;

use crate::{
    approvals::{self, Review},
    diff::{self, artifact, checks, print_checks, require_confirmation},
    output::{Output, cell, field, safe},
    rpc::Rpc,
    workspaces::Control,
};

#[derive(Clone, Copy, ValueEnum)]
#[value(rename_all = "snake_case")]
pub enum Status {
    Queued,
    Dispatching,
    Running,
    Cancelling,
    AwaitingReview,
    Merging,
    Merged,
    Completed,
    Rejected,
    Failed,
    Cancelled,
}

#[derive(Subcommand)]
pub enum Runs {
    List {
        #[arg(long)]
        project: Option<String>,
        #[arg(long)]
        status: Option<Status>,
        #[arg(long, default_value_t = 30, value_parser = clap::value_parser!(u8).range(1..=100))]
        limit: u8,
    },
    Show {
        run_id: String,
    },
    Watch {
        run_id: String,
    },
    Diff {
        run_id: String,
        #[arg(long)]
        stat: bool,
    },
    Checks {
        run_id: String,
    },
    Approve {
        run_id: String,
        #[command(flatten)]
        review: Review,
        /// Require the submitted head to match this reviewed commit.
        #[arg(long)]
        head_sha: Option<String>,
    },
    Reject {
        run_id: String,
        #[arg(short = 'm', long)]
        feedback: String,
    },
    Cancel {
        run_id: String,
    },
    Retry {
        run_id: String,
    },
}

impl Runs {
    pub async fn run(self, control: &Control, home: &Home) -> Result<()> {
        let rpc = &control.rpc;
        let output = control.output;
        let run_id = match &self {
            Self::List {
                project,
                status,
                limit,
            } => {
                let workspace = control.workspace(home, project.as_deref()).await?;
                let mut input = json!({"workspaceId": workspace, "limit": limit});
                if let Some(project) = project {
                    ensure!(valid_id(project), "invalid project ID");
                    input["projectId"] = json!(project);
                }
                if let Some(status) = status {
                    input["status"] = json!(
                        status
                            .to_possible_value()
                            .context("invalid status")?
                            .get_name()
                    );
                }
                let items = rpc.list("runs/listWorkspace", input).await?;
                return output.show(&items, || {
                    if items.is_empty() {
                        println!("No runs.");
                    }
                    items.iter().for_each(print_run);
                });
            }
            Self::Show { run_id }
            | Self::Watch { run_id }
            | Self::Diff { run_id, .. }
            | Self::Checks { run_id }
            | Self::Approve { run_id, .. }
            | Self::Reject { run_id, .. }
            | Self::Cancel { run_id }
            | Self::Retry { run_id } => run_id.clone(),
        };
        ensure!(valid_id(&run_id), "invalid run ID");
        let run = if control.workspace.is_some()
            || matches!(
                self,
                Self::Show { .. } | Self::Diff { .. } | Self::Approve { .. } | Self::Reject { .. }
            ) {
            let run = fetch(rpc, &run_id).await?;
            control.require_scope(&run)?;
            run
        } else {
            Value::Null
        };
        match self {
            Self::List { .. } => unreachable!(),
            Self::Show { .. } => {
                let report = checks(&artifacts(rpc, &run_id).await?);
                if output.json {
                    let mut run = run;
                    run["checks"] = report;
                    output.write(&run)
                } else {
                    print_run(&run);
                    for (key, label) in [
                        ("projectId", "Project"),
                        ("taskId", "Task"),
                        ("headSha", "Head"),
                        ("createdAt", "Created"),
                        ("startedAt", "Started"),
                        ("finishedAt", "Finished"),
                        ("errorCode", "Error"),
                        ("summary", "Summary"),
                    ] {
                        let value = field(&run, key);
                        if !value.is_empty() {
                            println!("{label}  {}", safe(value));
                        }
                    }
                    if run["timings"].is_object() {
                        println!("Timings (ms)  {}", run["timings"]);
                    }
                    print_checks(&report);
                    Ok(())
                }
            }
            Self::Watch { .. } => watch(rpc, &run_id, output).await,
            Self::Diff { stat, .. } => {
                diff::show(rpc, &artifacts(rpc, &run_id).await?, &run, stat, output).await
            }
            Self::Checks { .. } => {
                let report = checks(&artifacts(rpc, &run_id).await?);
                output.show(&report, || print_checks(&report))
            }
            Self::Approve {
                review, head_sha, ..
            } => {
                ensure!(
                    run["status"] == "awaiting_review",
                    "run is not awaiting review"
                );
                let head = field(&run, "headSha");
                ensure!(valid_sha(head), "run has no valid review head");
                ensure!(
                    head_sha.is_none_or(|expected| expected == head),
                    "run changed; review its current diff"
                );
                let items = artifacts(rpc, &run_id).await?;
                let diff = artifact(&items, "diff")
                    .context("review diff unavailable; wait for the artifact")?;
                require_confirmation(diff["truncated"] == true, review.confirm_truncated)?;
                if !run["botId"].is_null() {
                    let item = merge_approval(rpc, &run_id).await?;
                    ensure!(
                        item["payload"]["headSha"] == head,
                        "approval head changed; review the current diff"
                    );
                    let result = approvals::approve(rpc, &item, &review, false).await?;
                    return approvals::print_result(output, &result, "approved");
                }
                let result = rpc
                    .call(
                        "runs/approve",
                        json!({
                            "runId": run_id, "headSha": head, "deliveryMode": review.mode(),
                            "confirmTruncated": review.confirm_truncated,
                        }),
                    )
                    .await?;
                present(output, &result)
            }
            Self::Reject { feedback, .. } => {
                ensure!(
                    run["status"] == "awaiting_review",
                    "run is not awaiting review"
                );
                if !run["botId"].is_null() {
                    let item = merge_approval(rpc, &run_id).await?;
                    let result = approvals::reject(rpc, &item, Some(feedback), false).await?;
                    return approvals::print_result(output, &result, "rejected");
                }
                let result = rpc
                    .call(
                        "runs/reject",
                        json!({"runId": run_id, "feedback": feedback}),
                    )
                    .await?;
                present(output, &result)
            }
            Self::Cancel { .. } => mutate_run(rpc, output, "runs/cancel", &run_id).await,
            Self::Retry { .. } => mutate_run(rpc, output, "runs/retry", &run_id).await,
        }
    }
}

async fn mutate_run(rpc: &Rpc, output: Output, method: &str, id: &str) -> Result<()> {
    let result = rpc.call(method, json!({"runId": id})).await?;
    present(output, &result)
}

async fn merge_approval(rpc: &Rpc, id: &str) -> Result<Value> {
    let items = run_approvals(rpc, id).await?;
    items
        .into_iter()
        .find(|item| item["kind"] == "merge_diff" && item["status"] == "pending")
        .context("no pending merge approval; inspect this run in Kipivo")
}

async fn run_approvals(rpc: &Rpc, id: &str) -> Result<Vec<Value>> {
    rpc.list("approvals/listRun", json!({"runId": id})).await
}

async fn fetch(rpc: &Rpc, id: &str) -> Result<Value> {
    rpc.call("runs/get", json!({"runId": id})).await
}

async fn artifacts(rpc: &Rpc, id: &str) -> Result<Vec<Value>> {
    rpc.list("runs/listArtifacts", json!({"runId": id})).await
}

fn print_run(run: &Value) {
    println!(
        "{}  {}  {}",
        cell(run, "id"),
        cell(run, "status"),
        cell(run, "executor")
    );
}

fn present(output: Output, run: &Value) -> Result<()> {
    output.show(run, || print_run(run))
}
