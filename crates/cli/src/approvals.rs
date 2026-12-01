use anyhow::{Result, ensure};
use clap::{Args, Subcommand};
use kipivo_runner::{Home, wire::valid_id};
use serde_json::{Value, json};

use crate::{
    diff::require_confirmation,
    output::{Output, cell, field, safe},
    rpc::Rpc,
    workspaces::Control,
};

#[derive(Subcommand)]
pub enum Approvals {
    /// List recent workspace approvals.
    List {
        #[arg(long)]
        pending: bool,
        /// Return approvals older than this approval ID.
        #[arg(long)]
        before: Option<String>,
    },
    Show {
        approval_id: String,
    },
    Approve {
        approval_id: String,
        #[command(flatten)]
        review: Review,
        /// Save an allow rule for this exact target when supported.
        #[arg(long)]
        allow: bool,
    },
    Reject {
        approval_id: String,
        #[arg(short = 'm', long)]
        note: Option<String>,
        /// Save a block rule for this exact target when supported.
        #[arg(long)]
        block: bool,
    },
}

#[derive(Args)]
pub struct Review {
    /// Finish the review by retaining the branch.
    #[arg(long)]
    pub keep_branch: bool,
    /// Confirm review of a truncated diff or patch.
    #[arg(long)]
    pub confirm_truncated: bool,
}

impl Review {
    pub fn mode(&self) -> &'static str {
        if self.keep_branch {
            "keep_branch"
        } else {
            "squash"
        }
    }
}

impl Approvals {
    pub async fn run(self, control: &Control, home: &Home) -> Result<()> {
        match self {
            Self::List { pending, before } => {
                let workspace = control.workspace(home, None).await?;
                let mut input = json!({"workspaceId": workspace, "pending": pending});
                if let Some(before) = before {
                    ensure!(valid_id(&before), "invalid approval ID");
                    input["before"] = json!(before);
                }
                let items = control.rpc.list("approvals/listWorkspace", input).await?;
                control.output.show(&items, || {
                    if items.is_empty() {
                        println!("No approvals.");
                    }
                    for item in &items {
                        print_summary(item);
                    }
                    if items.len() == 100 {
                        println!(
                            "More results may be available with --before {}.",
                            cell(&items[99], "id")
                        );
                    }
                })
            }
            Self::Show { approval_id } => {
                let item = fetch(control, &approval_id).await?;
                control.output.show(&item, || {
                    print_summary(&item);
                    println!(
                        "{}",
                        safe(&serde_json::to_string_pretty(&item["payload"]).unwrap_or_default())
                    );
                })
            }
            Self::Approve {
                approval_id,
                review,
                allow,
            } => {
                let item = fetch(control, &approval_id).await?;
                let result = approve(&control.rpc, &item, &review, allow).await?;
                print_result(control.output, &result, "approved")
            }
            Self::Reject {
                approval_id,
                note,
                block,
            } => {
                let item = fetch(control, &approval_id).await?;
                let result = reject(&control.rpc, &item, note, block).await?;
                print_result(control.output, &result, "rejected")
            }
        }
    }
}

async fn fetch(control: &Control, id: &str) -> Result<Value> {
    ensure!(valid_id(id), "invalid approval ID");
    let item = control
        .rpc
        .call("approvals/get", json!({"approvalId": id}))
        .await?;
    control.require_scope(&item)?;
    Ok(item)
}

fn print_summary(item: &Value) {
    println!(
        "{}  {}  {}  {}",
        cell(item, "id"),
        cell(item, "status"),
        cell(item, "kind"),
        cell(&item["payload"]["target"], "value")
    );
}

pub fn print_result(output: Output, result: &Value, expected: &str) -> Result<()> {
    output.show(result, || print_summary(result))?;
    ensure!(
        result["status"] == expected,
        "approval ended as {}",
        cell(result, "status")
    );
    Ok(())
}

fn can_decide(item: &Value) -> Result<()> {
    ensure!(
        !matches!(
            field(item, "kind"),
            "agent_question" | "plan_review" | "human_takeover"
        ),
        "this approval requires interactive input or a full review; open it in Kipivo Web or Desktop"
    );
    ensure!(
        item["status"] == "pending",
        "approval is {}",
        cell(item, "status")
    );
    Ok(())
}

pub async fn approve(rpc: &Rpc, item: &Value, review: &Review, allow: bool) -> Result<Value> {
    can_decide(item)?;
    let merge = item["kind"] == "merge_diff";
    ensure!(
        merge || !review.keep_branch,
        "--keep-branch applies to merge approvals"
    );
    ensure!(
        !merge || !allow,
        "--allow requires a tool or external action"
    );
    require_confirmation(
        item["payload"]["requiresTruncationConfirmation"] == true
            || item["payload"]["patchTruncated"] == true,
        review.confirm_truncated,
    )?;
    let mut input = json!({
        "approvalId": item["id"], "decision": "approve",
        "confirmTruncated": review.confirm_truncated, "addAllow": allow,
    });
    if merge {
        input["deliveryMode"] = json!(review.mode());
    }
    rpc.call("approvals/decide", input).await
}

pub async fn reject(rpc: &Rpc, item: &Value, note: Option<String>, block: bool) -> Result<Value> {
    can_decide(item)?;
    let merge = item["kind"] == "merge_diff";
    ensure!(
        !merge || !block,
        "--block requires a tool or external action"
    );
    let mut input = json!({"approvalId": item["id"], "decision": "reject", "addBlock": block});
    if let Some(note) = note {
        ensure!(
            merge || item["payload"]["acceptsNote"] == true,
            "this approval does not accept a note"
        );
        input[if merge { "feedback" } else { "note" }] = json!(note);
    }
    rpc.call("approvals/decide", input).await
}
