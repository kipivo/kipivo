mod api;
mod doctor;
mod logs;

use anyhow::{Context, Result, ensure};
use clap::{Parser, Subcommand};
use kipivo_runner::{Binding, Home};

#[derive(Parser)]
#[command(version, about = "Kipivo local runner")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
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

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let home = Home::discover()?;
    match cli.command {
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
            let project = api::link(&credentials, &repo).await?;
            ensure!(
                project.repo_url == repo.repo_url,
                "API returned a different repository"
            );
            home.bind(
                project.id.clone(),
                Binding {
                    local_path: repo.path,
                    repo_url: project.repo_url,
                    default_branch: project.default_branch,
                },
            )?;
            println!("Linked project {}", project.id);
        }
        Command::Daemon { executor } => kipivo_runner::run_daemon(home, executor).await?,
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
