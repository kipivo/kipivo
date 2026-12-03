mod api;
mod approvals;
mod auth;
mod backup;
mod bots;
mod diff;
mod doctor;
mod local;
mod logs;
mod output;
mod rpc;
mod runs;
mod service;
mod watch;
mod workspaces;

use anyhow::{Context, Result};
use clap::{CommandFactory, Parser, Subcommand};
use kipivo_runner::Home;
use output::Output;
use serde_json::json;
use workspaces::Control;

#[derive(Parser)]
#[command(version, about = "Kipivo runner and workspace CLI")]
struct Cli {
    /// Emit JSON (newline-delimited for live progress).
    #[arg(long, global = true)]
    json: bool,
    /// Override workspace selection for control-plane commands.
    #[arg(
        long,
        global = true,
        env = "KIPIVO_WORKSPACE_ID",
        id = "workspace_override"
    )]
    workspace: Option<String>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Configure terminal hooks for supported coding tools.
    Hooks {
        #[arg(value_parser = ["install", "remove", "status"])]
        action: String,
        #[arg(long, default_value = "all", value_parser = ["claude", "codex", "antigravity", "all"])]
        agent: String,
        #[arg(long)]
        dir: Option<std::path::PathBuf>,
    },
    /// Enable or disable forwarding of terminal approvals.
    Away {
        #[arg(value_parser = ["on", "off", "status"])]
        action: String,
    },
    #[command(hide = true)]
    HookRelay {
        #[arg(long)]
        agent: String,
        #[arg(long)]
        host_callback: bool,
        #[arg(long)]
        resolved: Option<String>,
    },
    /// Register this machine using browser approval.
    Login {
        #[arg(long)]
        name: Option<String>,
        /// Print the verification URL without opening a browser.
        #[arg(long)]
        no_open: bool,
    },
    /// Link the current Git repository or scan a directory for repositories.
    Link(local::LinkArgs),
    /// Unlink one or more local repository bindings.
    Unlink(local::UnlinkArgs),
    /// Revoke credentials and log out locally.
    Logout(auth::LogoutArgs),
    /// Manage this user account's CLI session.
    Auth {
        #[command(subcommand)]
        action: auth::AuthAction,
    },
    /// Manage the native user daemon service.
    Service(service::ServiceArgs),
    /// Scaffold .kipivo.toml from the current Git repository.
    Init {
        #[arg(long)]
        force: bool,
    },
    /// Validate the current checkout's .kipivo.toml.
    Validate {
        #[arg(long)]
        path: Option<std::path::PathBuf>,
        /// Execute the checks from the local checkout with runner timeouts.
        #[arg(long)]
        dry_run: bool,
    },
    /// Inspect or prune local runner worktrees.
    Worktrees {
        #[command(subcommand)]
        action: WorktreesAction,
    },
    /// Write shell completions to stdout.
    Completions { shell: CompletionShell },
    /// List workspaces or set the CLI default.
    Workspaces {
        #[command(subcommand)]
        action: workspaces::Workspaces,
    },
    /// Dispatch a run or send a task to a bot.
    Run(runs::RunArgs),
    /// Inspect runs, follow progress and perform review actions.
    Runs {
        #[command(subcommand)]
        action: runs::Runs,
    },
    /// Inspect and decide workspace approvals.
    Approvals {
        #[command(subcommand)]
        action: approvals::Approvals,
    },
    /// List, inspect or message workspace bots.
    Bots {
        #[command(subcommand)]
        action: bots::Bots,
    },
    /// Run the local daemon in the foreground.
    Daemon {
        #[arg(long, env = "KIPIVO_EXECUTOR")]
        executor: Option<String>,
        /// Override local runner routing labels (repeat to set more than one).
        #[arg(long = "label")]
        labels: Vec<String>,
    },
    /// Export a workspace through browser authorization.
    Backup {
        #[command(subcommand)]
        action: BackupAction,
    },
    /// Show local credentials, daemon and repository binding state.
    Status,
    /// Check the local runner and print a redacted diagnostic report.
    Doctor,
    /// Show the latest redacted daemon log entries.
    Logs {
        #[arg(long, default_value_t = 100)]
        lines: usize,
        #[arg(long)]
        follow: bool,
    },
}

#[derive(Subcommand)]
enum BackupAction {
    /// Save a private workspace archive to a new file.
    Export {
        #[arg(long, env = "KIPIVO_API_URL", default_value = "http://127.0.0.1:3000")]
        api_url: String,
        #[arg(long)]
        output: std::path::PathBuf,
        #[arg(long)]
        no_open: bool,
    },
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum CompletionShell {
    Bash,
    Zsh,
    Fish,
}

#[derive(Subcommand)]
enum WorktreesAction {
    List,
    Prune {
        /// Also discard changes in orphaned, unlocked worktrees.
        #[arg(long)]
        force: bool,
    },
}

pub(crate) fn default_api_url() -> String {
    std::env::var("KIPIVO_API_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            option_env!("KIPIVO_API_URL")
                .filter(|value| !value.trim().is_empty())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "http://127.0.0.1:3000".into())
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    if let Command::Completions { shell } = cli.command {
        let shell = match shell {
            CompletionShell::Bash => clap_complete::Shell::Bash,
            CompletionShell::Zsh => clap_complete::Shell::Zsh,
            CompletionShell::Fish => clap_complete::Shell::Fish,
        };
        clap_complete::generate(shell, &mut Cli::command(), "kipivo", &mut std::io::stdout());
        return Ok(());
    }
    let output = Output { json: cli.json };
    let home = Home::discover()?;
    let control = || Control::load(&home, cli.workspace.clone(), output);
    match cli.command {
        Command::Hooks { action, agent, dir } => {
            let binary = std::env::current_exe()?;
            let mut hooks = Vec::new();
            for name in if agent == "all" {
                vec!["claude", "codex", "antigravity"]
            } else {
                vec![agent.as_str()]
            } {
                let agent = kipivo_runner::TerminalAgent::parse(name)
                    .context("unknown terminal adapter")?;
                let lines = if action == "status" {
                    kipivo_runner::hook_status(&home, agent, dir.as_deref(), &binary)?
                } else {
                    vec![kipivo_runner::managed_hooks(
                        &home,
                        &action,
                        agent,
                        dir.as_deref(),
                        &binary,
                    )?]
                };
                hooks.push(json!({"agent": name, "lines": lines}));
            }
            let away = kipivo_runner::away_enabled(&home);
            output.show(&json!({"away": away, "hooks": hooks}), || {
                for item in hooks {
                    if let Some(lines) = item["lines"].as_array() {
                        for line in lines.iter().filter_map(serde_json::Value::as_str) {
                            println!("{line}");
                        }
                    }
                }
                println!("Away: {}", if away { "on" } else { "off" });
            })?;
        }
        Command::Away { action } => {
            if action != "status" {
                kipivo_runner::set_away(&home, action == "on").await?;
            }
            let away = kipivo_runner::away_enabled(&home);
            output.show(&json!({"away": away}), || {
                println!("Away: {}", if away { "on" } else { "off" });
            })?;
        }
        Command::HookRelay {
            agent,
            host_callback,
            resolved,
        } => {
            if let Some(agent) = kipivo_runner::TerminalAgent::parse(&agent)
                && let Some(reply) =
                    kipivo_runner::relay_hook(&home, agent, host_callback, resolved.as_deref())
                        .await
            {
                println!("{}", serde_json::to_string(&reply)?);
            }
        }
        Command::Login { name, no_open } => {
            let _daemon = home.stopped_daemon()?;
            let api_url = default_api_url();
            let name = name.unwrap_or_else(|| "Local runner".into());
            let (credentials, runner_id) = api::login(&api_url, &name, no_open).await?;
            if let Some(runner_id) = runner_id {
                home.save_registered_credentials(&credentials, &runner_id)?;
            } else {
                home.save_credentials(&credentials)?;
            }
            println!("Runner registered with {}", credentials.api_url);
            eprintln!("To use terminal workspace commands, run kipivo auth login.");
        }
        Command::Link(args) => args.run(&home, output).await?,
        Command::Unlink(args) => args.run(&home, output).await?,
        Command::Logout(args) => args.run(&home, output).await?,
        Command::Auth { action } => action.run(&home, output).await?,
        Command::Service(args) => args.run(&home, output).await?,
        Command::Init { force } => local::init(force, output).await?,
        Command::Validate { path, dry_run } => local::validate(path, dry_run, output).await?,
        Command::Completions { .. } => unreachable!(),
        Command::Worktrees {
            action: WorktreesAction::List,
        } => {
            let items = kipivo_runner::list_worktrees(&home).await?;
            output.show(&items, || {
                if items.is_empty() {
                    println!("No local worktrees.");
                }
                for item in &items {
                    let state = if item.active { "active" } else { "orphaned" };
                    let lock = if item.locked { ", Git locked" } else { "" };
                    let size = if item.size_partial { "≥" } else { "" };
                    println!(
                        "{state}{lock}  {size}{} B  {}  {}",
                        item.size_bytes,
                        item.branch.as_deref().unwrap_or("detached"),
                        item.path.display()
                    );
                }
            })?;
        }
        Command::Worktrees {
            action: WorktreesAction::Prune { force },
        } => {
            let items = kipivo_runner::prune_worktrees(&home, force).await?;
            output.show(&items, || {
                if items.is_empty() {
                    println!("No local worktrees.");
                }
                for item in &items {
                    println!("{}  {}", item.reason, item.path.display());
                }
            })?;
        }
        Command::Workspaces { action } => action.run(&home, cli.workspace, output).await?,
        Command::Run(args) => args.run(&control()?, &home).await?,
        Command::Runs { action } => action.run(&control()?, &home).await?,
        Command::Approvals { action } => action.run(&control()?, &home).await?,
        Command::Bots { action } => action.run(&control()?, &home).await?,
        Command::Daemon { executor, labels } => {
            kipivo_runner::run_daemon_with_labels(home, executor, labels).await?
        }
        Command::Backup {
            action:
                BackupAction::Export {
                    api_url,
                    output,
                    no_open,
                },
        } => {
            let workspace = cli
                .workspace
                .as_deref()
                .context("backup export requires --workspace")?;
            backup::export(&api_url, workspace, &output, no_open).await?
        }
        Command::Doctor => doctor::run(&home, cli.json).await?,
        Command::Logs { lines, follow } => logs::run(&home, lines, follow).await?,
        Command::Status => local::status(&home, output)?,
    }
    Ok(())
}
