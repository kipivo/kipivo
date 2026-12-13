mod revision;
mod tools;
use crate::process::ManagedOutput;
pub use revision::{merge_worktree_branch, restore_checkpoint, review_tree};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
pub use tools::{execute_bot_shell, execute_scoped_tool, resolve_confined_path};

use crate::{files, sandbox};
use kipivo_wire::{BotEnvironment, MergeStrategy, ProjectKind};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::atomic::AtomicBool;

#[derive(Debug, Default, Deserialize)]
pub struct KipivoConfig {
    #[serde(default)]
    pub checks: ChecksConfig,
}

#[derive(Debug, Default, Deserialize)]
pub struct ChecksConfig {
    #[serde(default)]
    pub commands: Vec<String>,
}

pub struct PreparedExecution {
    pub worktree_path: PathBuf,
    pub branch_name: Option<String>,
    pub base_sha: Option<String>,
}

pub fn prepare_execution_workspace(
    state_dir: &Path,
    execution_id: &str,
    project_kind: ProjectKind,
    root_path: &Path,
    requested_base_sha: Option<&str>,
) -> Result<PreparedExecution, String> {
    if execution_id.is_empty()
        || !execution_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
    {
        return Err("Invalid execution ID".into());
    }
    if !root_path.is_dir() || root_path.is_symlink() {
        return Err(format!(
            "project root path does not exist: {}",
            root_path.display()
        ));
    }

    match project_kind {
        ProjectKind::Directory => Ok(PreparedExecution {
            worktree_path: root_path.to_path_buf(),
            branch_name: None,
            base_sha: None,
        }),
        ProjectKind::Git => {
            if !root_path.join(".git").exists() {
                return Err("Git root must own its repository".into());
            }
            let base_sha = match requested_base_sha {
                Some(sha) if sha.starts_with('-') => return Err("Invalid Git revision".into()),
                Some(sha) => sha.to_string(),
                None => git_stdout(root_path, &["rev-parse", "HEAD"])?,
            };
            let worktrees_dir = state_dir.join("worktrees");
            fs::create_dir_all(&worktrees_dir)
                .map_err(|err| format!("failed to create worktrees dir: {err}"))?;
            let worktree_path = worktrees_dir.join(execution_id);
            let branch_name = format!("kipivo/{execution_id}");
            if worktrees_dir.is_symlink() || worktree_path.is_symlink() {
                return Err("Unsafe managed worktree".into());
            }
            if worktree_path.exists() {
                return Ok(PreparedExecution {
                    worktree_path,
                    branch_name: Some(branch_name),
                    base_sha: Some(base_sha),
                });
            }
            git_stdout(
                root_path,
                &[
                    "worktree",
                    "add",
                    "-b",
                    &branch_name,
                    &worktree_path.to_string_lossy(),
                    &base_sha,
                ],
            )?;
            Ok(PreparedExecution {
                worktree_path,
                branch_name: Some(branch_name),
                base_sha: Some(base_sha),
            })
        }
    }
}

pub fn load_trusted_config(
    root_path: &Path,
    is_git: bool,
    base_sha: Option<&str>,
) -> Result<KipivoConfig, String> {
    if is_git {
        let sha = base_sha.ok_or_else(|| "missing base_sha for git project".to_string())?;
        if git_stdout(
            root_path,
            &["ls-tree", "--name-only", sha, "--", ".kipivo.toml"],
        )?
        .is_empty()
        {
            return Ok(KipivoConfig::default());
        }
        let spec = format!("{sha}:.kipivo.toml");
        let mut child = git_command();
        child.args(["show", &spec]).current_dir(root_path);
        let output = child
            .managed_output()
            .map_err(|err| format!("failed to run git show: {err}"))?;
        if !output.status.success() {
            return Err("failed to read trusted check configuration".into());
        }
        let raw = String::from_utf8_lossy(&output.stdout);
        toml::from_str(&raw).map_err(|err| format!("invalid base_sha .kipivo.toml: {err}"))
    } else {
        let cfg_path = root_path.join(".kipivo.toml");
        if !cfg_path.exists() {
            return Ok(KipivoConfig::default());
        }
        let raw = fs::read_to_string(&cfg_path)
            .map_err(|err| format!("failed to read .kipivo.toml: {err}"))?;
        toml::from_str(&raw).map_err(|err| format!("invalid .kipivo.toml: {err}"))
    }
}

pub fn run_trusted_checks(
    root_path: &Path,
    worktree_path: &Path,
    is_git: bool,
    base_sha: Option<&str>,
    environment: Option<BotEnvironment>,
    cancelled: &AtomicBool,
) -> Result<Vec<Value>, String> {
    let config = load_trusted_config(root_path, is_git, base_sha)?;
    let mut results = Vec::new();
    for cmd in config.checks.commands {
        let output = match environment {
            Some(env) => sandbox::run(worktree_path, &cmd, env, None, cancelled)?,
            None => run_shell_command(worktree_path, &cmd)?,
        };
        let ok = output.status.success();
        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        let code = output.status.code();
        results.push(json!({
            "command": cmd,
            "ok": ok,
            "exitCode": code,
            "stdout": stdout,
            "stderr": stderr,
        }));
        if !ok {
            return Err(format!(
                "check command failed ({cmd}): exit={code:?} stderr={stderr}"
            ));
        }
    }
    Ok(results)
}

fn git_command() -> Command {
    let mut cmd = Command::new("git");
    cmd.args([
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "commit.gpgSign=false",
    ])
    .env("GIT_TERMINAL_PROMPT", "0");
    cmd
}

fn git_stdout(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let mut child = git_command();
    child.args(args).current_dir(cwd);
    let output = child
        .managed_output()
        .map_err(|err| format!("failed to spawn git {:?}: {err}", args))?;
    if !output.status.success() {
        return Err(format!(
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn run_shell_command(cwd: &Path, cmd: &str) -> Result<std::process::Output, String> {
    #[cfg(windows)]
    let (program, flag) = ("cmd", "/C");
    #[cfg(not(windows))]
    let (program, flag) = ("sh", "-c");
    let mut command = Command::new(program);
    command.args([flag, cmd]).current_dir(cwd);
    command
        .managed_output()
        .map_err(|err| format!("failed to execute shell command: {err}"))
}
