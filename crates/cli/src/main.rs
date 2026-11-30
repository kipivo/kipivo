mod api;
mod backup;
mod doctor;
mod logs;

use anyhow::{Context, Result, ensure};
use clap::{Parser, Subcommand};
use kipivo_runner::Home;

#[derive(Parser)]
#[command(version, about = "Kipivo local runner")]
struct Cli {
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
        #[arg(long, env = "KIPIVO_API_URL", default_value = "http://127.0.0.1:3000")]
        api_url: String,
        #[arg(long)]
        name: Option<String>,
        /// Print the verification URL without opening a browser.
        #[arg(long)]
        no_open: bool,
    },
    /// Link the current Git repository using its origin and default branch.
    Link,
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
    Doctor {
        #[arg(long)]
        json: bool,
    },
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
        workspace: String,
        #[arg(long)]
        output: std::path::PathBuf,
        #[arg(long)]
        no_open: bool,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let home = Home::discover()?;
    match cli.command {
        Command::Hooks { action, agent, dir } => {
            let binary = std::env::current_exe()?;
            for name in if agent == "all" {
                vec!["claude", "codex", "antigravity"]
            } else {
                vec![agent.as_str()]
            } {
                let agent = kipivo_runner::TerminalAgent::parse(name)
                    .context("unknown terminal adapter")?;
                if action == "status" {
                    for line in kipivo_runner::hook_status(&home, agent, dir.as_deref(), &binary)? {
                        println!("{line}");
                    }
                } else {
                    println!(
                        "{}",
                        kipivo_runner::managed_hooks(
                            &home,
                            &action,
                            agent,
                            dir.as_deref(),
                            &binary
                        )?
                    );
                }
            }
            println!(
                "Away: {}",
                if kipivo_runner::away_enabled(&home) {
                    "on"
                } else {
                    "off"
                }
            );
        }
        Command::Away { action } => {
            if action != "status" {
                kipivo_runner::set_away(&home, action == "on").await?;
            }
            println!(
                "Away: {}",
                if kipivo_runner::away_enabled(&home) {
                    "on"
                } else {
                    "off"
                }
            );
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
        Command::Login {
            api_url,
            name,
            no_open,
        } => {
            ensure!(
                !home.daemon_running()?,
                "stop the running daemon before logging in again"
            );
            let name = name.unwrap_or_else(|| "Local runner".into());
            let (credentials, runner_id) = api::login(&api_url, &name, no_open).await?;
            if let Some(runner_id) = runner_id {
                home.save_registered_credentials(&credentials, &runner_id)?;
            } else {
                home.save_credentials(&credentials)?;
            }
            println!("Runner registered with {}", credentials.api_url);
        }
        Command::Link => {
            let credentials = home.credentials()?.context("run kipivo login first")?;
            let repo = kipivo_runner::inspect_repository(&std::env::current_dir()?).await?;
            let project_id =
                kipivo_runner::link_repository(&home, &credentials, repo, None).await?;
            println!("Linked project {project_id}");
        }
        Command::Daemon { executor, labels } => {
            kipivo_runner::run_daemon_with_labels(home, executor, labels).await?
        }
        Command::Backup {
            action:
                BackupAction::Export {
                    api_url,
                    workspace,
                    output,
                    no_open,
                },
        } => backup::export(&api_url, &workspace, &output, no_open).await?,
        Command::Doctor { json } => doctor::run(&home, json).await?,
        Command::Logs { lines, follow } => logs::run(&home, lines, follow).await?,
        Command::Status => {
            match home.credentials()? {
                Some(credentials) => println!(
                    "Logged in to {}",
                    kipivo_runner::api_url(&credentials.api_url)?
                ),
                None => println!("Not logged in"),
            }
            println!(
                "Daemon: {}",
                if home.daemon_running()? {
                    "running"
                } else {
                    "stopped"
                }
            );
            let projects = home.bindings()?;
            println!("Linked projects: {}", projects.len());
            for (id, binding) in projects {
                println!(
                    "  {id}  {} ({})",
                    binding.local_path.display(),
                    binding.default_branch
                );
            }
        }
    }
    Ok(())
}
