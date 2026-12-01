use anyhow::{Context, Result, bail, ensure};
use clap::Subcommand;
use kipivo_runner::{Home, wire::valid_id};
use serde_json::{Value, json};

use crate::{
    output::{Output, cell, field, safe},
    rpc::Rpc,
    runs,
    watch::{Watch, interruptible, read},
    workspaces::Control,
};

#[derive(Subcommand)]
pub enum Bots {
    List,
    Show {
        bot: String,
    },
    Send {
        bot: String,
        message: String,
        #[arg(long)]
        watch: bool,
    },
}

impl Bots {
    pub async fn run(self, control: &Control, home: &Home) -> Result<()> {
        let workspace = control.workspace(home, None).await?;
        let output = control.output;
        match self {
            Self::List => {
                let items = list(&control.rpc, &workspace).await?;
                output.show(&items, || {
                    if items.is_empty() {
                        println!("No bots.");
                    }
                    items.iter().for_each(print_bot);
                })
            }
            Self::Show { bot } => {
                let bot = resolve(&control.rpc, &workspace, &bot).await?;
                let messages = control
                    .rpc
                    .list("messages/list", json!({"botId": bot["id"]}))
                    .await?;
                output.show(&json!({"bot": bot, "messages": messages}), || {
                    print_bot(&bot);
                    for (key, label) in [
                        ("defaultProjectId", "Project"),
                        ("defaultExecutor", "Executor"),
                        ("defaultModel", "Model"),
                        ("approvalMode", "Approval policy"),
                    ] {
                        let value = cell(&bot, key);
                        if !value.is_empty() {
                            println!("{label}  {value}");
                        }
                    }
                    if messages.is_empty() {
                        println!("No messages.");
                    }
                    for message in &messages {
                        let link = match (message["runId"].as_str(), message["approvalId"].as_str())
                        {
                            (Some(id), _) => format!(" (run {})", safe(id)),
                            (_, Some(id)) => format!(" (approval {})", safe(id)),
                            _ => String::new(),
                        };
                        println!(
                            "{} {}{link}\n{}",
                            cell(message, "createdAt"),
                            cell(message, "role"),
                            safe(field(message, "content"))
                        );
                    }
                })
            }
            Self::Send {
                bot,
                message,
                watch,
            } => send(control, &workspace, &bot, &message, watch, json!({})).await,
        }
    }
}

async fn list(rpc: &Rpc, workspace: &str) -> Result<Vec<Value>> {
    rpc.list("bots/list", json!({"workspaceId": workspace}))
        .await
}

async fn resolve(rpc: &Rpc, workspace: &str, bot: &str) -> Result<Value> {
    if valid_id(bot) {
        let item = rpc.call("bots/get", json!({"botId": bot})).await?;
        ensure!(
            item["workspaceId"] == workspace,
            "bot is outside the selected workspace"
        );
        return Ok(item);
    }
    let mut matches = list(rpc, workspace)
        .await?
        .into_iter()
        .filter(|item| field(item, "name").eq_ignore_ascii_case(bot));
    let bot = matches.next().context("no matching bot in workspace")?;
    ensure!(matches.next().is_none(), "ambiguous bot name; use its ID");
    Ok(bot)
}

fn print_bot(bot: &Value) {
    println!(
        "{}  {}  {}",
        cell(bot, "id"),
        cell(bot, "name"),
        cell(bot, "runtimeMode")
    );
}

pub async fn send(
    control: &Control,
    workspace: &str,
    bot: &str,
    text: &str,
    watch: bool,
    mut options: Value,
) -> Result<()> {
    let bot = resolve(&control.rpc, workspace, bot).await?;
    let bot_id = field(&bot, "id");
    ensure!(valid_id(bot_id), "invalid bot ID returned");
    if bot["runtimeMode"] == "cloud_pi" {
        ensure!(
            options["requiredLabels"].is_null()
                && options["executor"].is_null()
                && options["model"].is_null(),
            "cloud bots use their configured executor and model; runner labels require a runner bot"
        );
    }
    options["botId"] = json!(bot_id);
    options["content"] = json!(text);
    let response = control.rpc.call("messages/send", options).await?;
    let message = &response["message"];
    let message_id = field(message, "id");
    let run_id = response["runId"].as_str();
    let output = control.output;
    if watch && output.json {
        output.write(&json!({"type": "message", "result": response}))?;
    } else {
        output.show(&response, || {
            println!("Sent message {}", safe(message_id));
            if let Some(id) = run_id {
                println!("Run {}", safe(id));
            }
        })?;
    }
    if watch {
        if let Some(run_id) = run_id {
            return runs::watch(&control.rpc, run_id, output).await;
        }
        if message["cloudTurnStatus"].as_str().is_some() {
            return interruptible(follow_turn(
                &control.rpc,
                output,
                workspace,
                bot_id,
                message_id,
            ))
            .await;
        }
        if !output.json {
            println!("This message did not start a run.");
        }
    }
    Ok(())
}

async fn follow_turn(
    rpc: &Rpc,
    output: Output,
    workspace: &str,
    bot_id: &str,
    id: &str,
) -> Result<()> {
    ensure!(valid_id(id), "invalid turn ID");
    let mut watch = Watch::new(rpc, format!("workspace:{workspace}"));
    let mut previous = String::new();
    let mut seen = String::new();
    loop {
        let turn =
            read(|| rpc.call("messages/turn", json!({"botId": bot_id, "messageId": id}))).await?;
        let status = field(&turn, "status");
        let reply = field(&turn["reply"], "content");
        let approval_id = field(&turn, "approvalId");
        if status != previous || reply != seen {
            if output.json {
                output.write(&json!({"type": "turn", "turn": turn}))?;
            } else {
                if status != previous {
                    println!("Bot turn  {}", safe(status));
                }
                if reply != seen && !reply.is_empty() {
                    println!("{}", safe(reply.strip_prefix(&seen).unwrap_or(reply)));
                }
            }
            previous = status.into();
            seen = reply.into();
        }
        if let Some(run) = turn["runId"].as_str() {
            return runs::watch(rpc, run, output).await;
        }
        if valid_id(approval_id) {
            output.show(
                &json!({"type": "approval", "approvalId": approval_id}),
                || {
                    println!("Approval needed  kipivo approvals show {approval_id}");
                },
            )?;
            return Ok(());
        }
        match status {
            "queued" | "running" => watch.next().await,
            "complete" | "failed" | "cancelled" => return Ok(()),
            _ => bail!("unrecognized bot turn status"),
        }
    }
}
