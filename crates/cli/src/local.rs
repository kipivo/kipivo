use anyhow::{Context, Result, ensure};
use clap::Args;
use kipivo_runner::{
    Home, ProjectKind, UnlinkTarget, inspect_directory, inspect_repository, inspect_target,
    scan_repositories_to_depth,
};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use crate::output::{Output, cell};

#[derive(Args)]
pub struct LinkArgs {
    /// Scan a directory for local Git repositories.
    #[arg(long)]
    scan: Option<PathBuf>,
    #[arg(long, requires = "scan", value_parser = clap::value_parser!(u8).range(0..=32))]
    depth: Option<u8>,
    #[arg(long, requires = "scan")]
    dry_run: bool,
    /// Link the current folder as a plain local directory without Git worktrees or merges.
    #[arg(long, conflicts_with = "scan")]
    directory: bool,
}

impl LinkArgs {
    pub async fn run(self, home: &Home, output: Output) -> Result<()> {
        let Some(root) = self.scan else {
            let credentials = home.credentials()?.context("run kipivo login first")?;
            let cwd = std::env::current_dir()?;
            let project = if self.directory {
                let dir = inspect_directory(&cwd)?;
                kipivo_runner::link_directory(home, &credentials, dir, None).await?
            } else {
                let target = inspect_target(&cwd).await?;
                kipivo_runner::link_target(home, &credentials, target, None).await?
            };
            return output.show(&json!({"projectId": project}), || {
                println!("Linked project {project}");
            });
        };

        let candidates =
            scan_repositories_to_depth(&root, usize::from(self.depth.unwrap_or(2))).await?;
        if self.dry_run {
            return output.show(&candidates, || {
                if candidates.is_empty() {
                    println!("No Git repositories found.");
                }
                for item in &candidates {
                    let status = if item.ready {
                        "ready"
                    } else {
                        "requires an origin and default branch"
                    };
                    println!("{}  {status}", item.path.display());
                }
            });
        }

        let credentials = home.credentials()?.context("run kipivo login first")?;
        let mut failed = 0;
        let mut results = Vec::with_capacity(candidates.len());
        for item in candidates {
            let path = &item.path;
            if !item.ready {
                results.push(json!({"path": path, "status": "skipped", "reason": "missing origin or default branch"}));
                continue;
            }
            let result = async {
                let repo = inspect_repository(path).await?;
                kipivo_runner::link_repository(home, &credentials, repo, None).await
            }
            .await;
            match result {
                Ok(project) => {
                    results.push(json!({"path": path, "status": "linked", "projectId": project}))
                }
                Err(error) => {
                    failed += 1;
                    // Diagnostics from Git may contain repository URLs with credentials.
                    let reason = error.to_string();
                    let reason = if reason.starts_with("binding.link failed (") {
                        reason.as_str()
                    } else {
                        "link failed"
                    };
                    results.push(json!({"path": path, "status": "failed", "reason": reason}));
                }
            }
        }
        output.show(&results, || {
            if results.is_empty() {
                println!("No Git repositories found.");
            }
            for item in &results {
                println!(
                    "{}  {} {}{}",
                    cell(item, "path"),
                    cell(item, "status"),
                    cell(item, "projectId"),
                    cell(item, "reason")
                );
            }
        })?;
        ensure!(failed == 0, "{failed} repositories could not be linked");
        Ok(())
    }
}

#[derive(Args)]
pub struct UnlinkArgs {
    #[arg(conflicts_with_all = ["path", "all"])]
    project_id: Option<String>,
    #[arg(long, conflicts_with = "all")]
    path: Option<PathBuf>,
    #[arg(long)]
    all: bool,
    /// Remove local bindings while offline.
    #[arg(long)]
    local_only: bool,
}

impl UnlinkArgs {
    pub async fn run(self, home: &Home, output: Output) -> Result<()> {
        let target = match (self.all, self.project_id) {
            (true, _) => UnlinkTarget::All,
            (_, Some(id)) => UnlinkTarget::Project(id),
            _ => UnlinkTarget::Path(self.path.unwrap_or(std::env::current_dir()?)),
        };
        let report = kipivo_runner::unlink_repositories(home, target, self.local_only).await?;
        output.show(&json!({"unlinked": report.unlinked, "failures": report.failures, "localOnly": self.local_only}), || {
            if report.unlinked.is_empty() && report.failures.is_empty() {
                println!("No linked projects.");
            }
            for id in &report.unlinked {
                println!("Unlinked project {id}");
            }
            for failure in &report.failures {
                eprintln!("{}  {}", failure.project_id, failure.reason);
            }
        })?;
        ensure!(
            report.failures.is_empty(),
            "{} bindings could not be unlinked",
            report.failures.len()
        );
        Ok(())
    }
}

pub fn status(home: &Home, output: Output) -> Result<()> {
    let origin = home
        .credentials()?
        .map(|c| kipivo_runner::api_url(&c.api_url))
        .transpose()?;
    let running = home.daemon_running()?;
    let bindings = home.bindings()?;
    let state = if running { "running" } else { "stopped" };
    let user = home.user_session().ok().flatten().is_some();
    output.show(
        &json!({"apiUrl": origin.as_ref().map(url::Url::as_str), "daemon": state,
            "projects": bindings.iter().map(|(id, binding)| json!({
            "projectId": id,
            "kind": binding.kind,
            "localPath": binding.local_path,
            "defaultBranch": if binding.kind == ProjectKind::Directory { Value::Null } else { json!(binding.default_branch) }
        })).collect::<Vec<_>>(), "userSessionStored": user}),
        || {
            match &origin {
                Some(origin) => println!("Logged in to {origin}"),
                None => println!("Not logged in"),
            }
            println!("Daemon: {state}");
            println!("Linked projects: {}", bindings.len());
            for (id, binding) in bindings {
                let label = if binding.kind == ProjectKind::Directory {
                    "directory"
                } else {
                    binding.default_branch.as_str()
                };
                println!("  {id}  {} ({label})", binding.local_path.display());
            }
        },
    )
}

fn scaffold(root: &Path) -> String {
    let package = fs::read(root.join("package.json"))
        .ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok());
    let test_script = package
        .as_ref()
        .and_then(|package| package["scripts"]["test"].as_str())
        .is_some_and(|script| {
            !script.trim().is_empty() && !script.contains("Error: no test specified")
        });
    let mut checks = Vec::new();
    if test_script {
        let declared = package
            .as_ref()
            .and_then(|value| value["packageManager"].as_str())
            .and_then(|value| value.split_once('@'))
            .map(|(name, _)| name);
        let manager = if declared == Some("bun")
            || root.join("bun.lock").is_file()
            || root.join("bun.lockb").is_file()
        {
            "bun run test"
        } else if declared == Some("pnpm") || root.join("pnpm-lock.yaml").is_file() {
            "pnpm test"
        } else if declared == Some("yarn") || root.join("yarn.lock").is_file() {
            "yarn test"
        } else {
            "npm test"
        };
        checks.push(("javascript", manager));
    }
    for (file, name, command) in [
        ("Cargo.toml", "rust", "cargo check"),
        ("pyproject.toml", "python", "python3 -m unittest discover"),
        ("go.mod", "go", "go test ./..."),
    ] {
        if root.join(file).is_file() {
            checks.push((name, command));
        }
    }
    if checks.is_empty() {
        checks.push((
            "whitespace",
            "git diff --check && git show --format= --check HEAD",
        ));
    }
    let mut config = String::from("[checks]\n");
    for (name, command) in checks {
        config.push_str(&format!("{name} = \"{command}\"\n"));
    }
    config
}

pub async fn init(force: bool, output: Output) -> Result<()> {
    let path = kipivo_runner::repository_root(&std::env::current_dir()?).await?;
    let config = path.join(".kipivo.toml");
    let mut file = tempfile::NamedTempFile::new_in(&path)?;
    file.write_all(scaffold(&path).as_bytes())?;
    file.as_file().sync_all()?;
    if force {
        file.persist(&config)?;
    } else {
        file.persist_noclobber(&config)
            .map_err(|error| error.error)
            .context("could not create .kipivo.toml; use --force to replace an existing file")?;
    }
    output.show(&json!({"path": config}), || {
        println!(
            "Created {}. Run kipivo validate to check it.",
            config.display()
        );
    })
}

pub async fn validate(path: Option<PathBuf>, dry_run: bool, output: Output) -> Result<()> {
    let path = path.unwrap_or(std::env::current_dir()?);
    let root = kipivo_runner::repository_root(&path).await?;
    let report = kipivo_runner::validate_checks(&root, dry_run).await?;
    let results = report["results"]
        .as_array()
        .context("invalid check results")?;
    output.show(&report, || {
        println!(
            "Valid .kipivo.toml ({} checks)",
            report["checks"].as_array().map_or(0, Vec::len)
        );
        for check in results {
            println!("{}  {}", cell(check, "name"), cell(check, "status"));
        }
    })?;
    ensure!(
        results.iter().all(|item| item["status"] == "passed"),
        "one or more local checks failed"
    );
    Ok(())
}
