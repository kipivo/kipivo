use anyhow::{Context, Result, bail, ensure};
use kipivo_runner::wire::valid_id;
use serde_json::{Value, json};
use std::collections::BTreeSet;

use super::{artifacts, fetch, print_run, run_approvals};
use crate::{
    diff::{checks, print_checks},
    output::{Output, cell, field, safe},
    rpc::Rpc,
    watch::{Watch, interruptible, read},
};

pub async fn watch(rpc: &Rpc, id: &str, output: Output) -> Result<()> {
    ensure!(valid_id(id), "invalid run ID");
    interruptible(follow(rpc, id, output)).await
}

async fn follow(rpc: &Rpc, id: &str, output: Output) -> Result<()> {
    let mut watch = Watch::new(rpc, format!("run:{id}"));
    let mut after = 0;
    let mut previous = String::new();
    let mut approvals_seen = BTreeSet::new();
    loop {
        let run = read(|| fetch(rpc, id)).await?;
        let status = field(&run, "status");
        if status != previous {
            output.show(&json!({"type": "run", "run": run}), || print_run(&run))?;
            previous = status.to_owned();
        }
        loop {
            let events =
                read(|| rpc.list("listEvents", json!({"runId": id, "afterSeq": after}))).await?;
            for item in &events {
                let next = item["seq"].as_u64().context("invalid run event cursor")?;
                ensure!(next > after, "run event cursor failed to advance");
                after = next;
                output.show(
                    &json!({"type": "event", "runId": id, "event": item}),
                    || print_event(item),
                )?;
            }
            if events.len() < 500 {
                break;
            }
        }
        match status {
            "merged" | "completed" | "rejected" | "failed" | "cancelled" | "awaiting_review" => {
                let report = checks(&read(|| artifacts(rpc, id)).await?);
                let next = match status {
                    "awaiting_review" => format!("kipivo runs diff {id}"),
                    "failed" | "cancelled" => format!("kipivo runs retry {id}"),
                    _ => format!("kipivo runs show {id}"),
                };
                output.show(
                    &json!({"type": "checks", "runId": id, "checks": report, "next": next}),
                    || {
                        print_checks(&report);
                        if status == "awaiting_review" {
                            println!("Review with {next}, then approve or reject.");
                        } else {
                            println!("Next  {next}");
                        }
                    },
                )?;
                return Ok(());
            }
            "running" => {
                for item in read(|| run_approvals(rpc, id)).await? {
                    let approval_id = field(&item, "id");
                    if item["status"] == "pending"
                        && valid_id(approval_id)
                        && approvals_seen.insert(approval_id.to_owned())
                    {
                        output.show(&json!({"type": "approval", "approval": item}), || {
                            println!("Approval needed  kipivo approvals show {approval_id}");
                        })?;
                    }
                }
            }
            "queued" | "dispatching" | "cancelling" | "merging" => {}
            _ => bail!("unrecognized run status"),
        }
        watch.next().await;
    }
}

fn print_event(item: &Value) {
    let kind = cell(item, "kind");
    let payload = &item["payload"];
    let seq = item["seq"].as_u64().unwrap_or_default();
    let detail = match kind.as_str() {
        "agent.message" | "agent.thought" => safe(field(payload, "text")),
        "check.started" | "check.completed" => {
            format!("{} {}", cell(payload, "name"), cell(payload, "status"))
        }
        "executor.started" => cell(payload, "executor"),
        "executor.completed" => safe(field(payload, "summary")),
        "tool.started" | "tool.completed" => {
            format!("{} {}", cell(payload, "title"), cell(payload, "status"))
        }
        "file.changed" => cell(payload, "path"),
        _ => String::new(),
    };
    println!("{seq:>5}  {kind}  {detail}");
}
