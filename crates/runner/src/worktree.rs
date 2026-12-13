use crate::process::ManagedOutput;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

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

pub fn resolve_confined_path(base_dir: &Path, rel: &str) -> Result<PathBuf, String> {
    if base_dir.is_symlink() || !base_dir.is_dir() {
        return Err("Unsafe workspace root".into());
    }
    let mut path = base_dir.to_path_buf();
    // Examine even dangling links and ancestors of files that have yet to be created.
    for component in Path::new(rel).components() {
        let name = match component {
            Component::CurDir => continue,
            Component::Normal(name) if !name.eq_ignore_ascii_case(".git") => name,
            _ => return Err("Path escapes workspace or targets Git metadata".into()),
        };
        path.push(name);
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_dir() || (meta.is_file() && !files::shared(&meta)) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err("Unsafe file, link or directory in workspace path".into()),
        }
    }
    Ok(path)
}

pub fn execute_bot_shell(
    worktree_path: &Path,
    arguments_json: &str,
    environment: BotEnvironment,
    timeout_ms: Option<u64>,
    cancelled: &AtomicBool,
) -> Result<String, String> {
    let args: Value = serde_json::from_str(arguments_json).map_err(|_| "Invalid tool arguments")?;
    let cmd = args
        .get("cmd")
        .and_then(Value::as_str)
        .ok_or("missing cmd")?;
    let output = sandbox::run(worktree_path, cmd, environment, timeout_ms, cancelled)?;
    Ok(shell_result(output))
}

fn shell_result(output: std::process::Output) -> String {
    json!({
        "exitCode": output.status.code(),
        "stdout": String::from_utf8_lossy(&output.stdout),
        "stderr": String::from_utf8_lossy(&output.stderr),
    })
    .to_string()
}

pub fn execute_scoped_tool(
    worktree_path: &Path,
    tool_name: &str,
    arguments_json: &str,
    bot: bool,
) -> Result<String, String> {
    let args: Value =
        serde_json::from_str(arguments_json).map_err(|err| format!("invalid tool args: {err}"))?;
    if bot
        && args
            .get("path")
            .and_then(Value::as_str)
            .is_some_and(|rel| files::protected(Path::new(rel)))
    {
        return Err("Protected Bot path".into());
    }

    match tool_name {
        "read" => {
            let rel = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing path".to_string())?;
            let path = resolve_confined_path(worktree_path, rel)?;
            let content = files::text(worktree_path, &path).map_err(|err| {
                if err.kind() == std::io::ErrorKind::NotFound {
                    "FILE_NOT_FOUND".to_string()
                } else {
                    format!("failed to read {rel}: {err}")
                }
            })?;
            Ok(json!({ "path": rel, "content": content }).to_string())
        }
        "write" => {
            let rel = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing path".to_string())?;
            let content = args
                .get("content")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing content".to_string())?;
            let path = resolve_confined_path(worktree_path, rel)?;
            files::write(worktree_path, &path, content)
                .map_err(|err| format!("failed to write {rel}: {err}"))?;
            Ok(json!({ "path": rel, "bytes": content.len() }).to_string())
        }
        "edit" => {
            let rel = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing path".to_string())?;
            let target = args
                .get("target")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing target".to_string())?;
            let replacement = args
                .get("replacement")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing replacement".to_string())?;
            let path = resolve_confined_path(worktree_path, rel)?;
            let original = files::text(worktree_path, &path)
                .map_err(|err| format!("failed to read {rel}: {err}"))?;
            if !original.contains(target) {
                return Err(format!("target snippet not found in {rel}"));
            }
            let updated = original.replacen(target, replacement, 1);
            files::write(worktree_path, &path, &updated)
                .map_err(|err| format!("failed to write {rel}: {err}"))?;
            Ok(json!({ "path": rel, "updated": true }).to_string())
        }
        "list" => {
            let rel = args.get("path").and_then(Value::as_str).unwrap_or(".");
            let path = if rel == "." {
                worktree_path.to_path_buf()
            } else {
                resolve_confined_path(worktree_path, rel)?
            };
            let mut entries = Vec::new();
            for entry in files::entries(worktree_path, &path).map_err(|e| e.to_string())? {
                let name = entry.file_name().unwrap_or_default();
                if bot
                    && (files::protected(Path::new(name))
                        || entry.is_symlink()
                        || entry
                            .metadata()
                            .is_ok_and(|meta| meta.is_file() && files::shared(&meta)))
                {
                    continue;
                }
                entries.push(name.to_string_lossy().to_string());
            }
            entries.sort();
            Ok(json!({ "path": rel, "entries": entries }).to_string())
        }
        "grep" => {
            let pattern = args
                .get("pattern")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing pattern".to_string())?;
            if pattern.is_empty() {
                return Err("pattern must not be empty".to_string());
            }
            let rel = args.get("path").and_then(Value::as_str).unwrap_or(".");
            let root = resolve_confined_path(worktree_path, rel)?;
            let max_matches = args
                .get("maxMatches")
                .and_then(Value::as_u64)
                .unwrap_or(100)
                .min(500) as usize;
            let mut matches = Vec::new();
            grep_recursive(
                worktree_path,
                &root,
                pattern,
                max_matches,
                &mut matches,
                bot,
            )?;
            Ok(json!({ "pattern": pattern, "matches": matches }).to_string())
        }
        "git_diff" => {
            let base = args
                .get("baseRef")
                .and_then(Value::as_str)
                .unwrap_or("HEAD");
            if base.starts_with('-') {
                return Err("Invalid Git revision".into());
            }
            let mut cmd = git_command();
            cmd.args([
                "--literal-pathspecs",
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                base,
                "--",
            ]);
            if bot {
                let mut paths = git_command();
                paths.current_dir(worktree_path).args([
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-renames",
                    "--name-only",
                    "-z",
                    base,
                    "--",
                ]);
                let names = paths.managed_output().map_err(|e| e.to_string())?;
                if !names.status.success() {
                    return Err("Unable to inspect Git diff".into());
                }
                let visible: Vec<_> = names
                    .stdout
                    .split(|b| *b == 0)
                    .filter_map(|bytes| std::str::from_utf8(bytes).ok())
                    .filter(|rel| {
                        !rel.is_empty()
                            && !files::protected(Path::new(rel))
                            && resolve_confined_path(worktree_path, rel).is_ok()
                    })
                    .collect();
                if visible.is_empty() {
                    return Ok(json!({"diff":""}).to_string());
                }
                cmd.args(visible);
            }
            cmd.current_dir(worktree_path);
            let output = cmd
                .managed_output()
                .map_err(|err| format!("failed to run git diff: {err}"))?;
            if !output.status.success() {
                return Err(format!(
                    "git diff failed: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
            let diff = String::from_utf8_lossy(&output.stdout).to_string();
            Ok(json!({ "diff": diff }).to_string())
        }
        "checkpoint_create" => {
            let message = args
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("kipivo: checkpoint snapshot");
            let status = git_stdout(worktree_path, &["status", "--porcelain"])?;
            let committed = if !status.is_empty() {
                git_stdout(worktree_path, &["add", "-A"])?;
                git_stdout(
                    worktree_path,
                    &[
                        "-c",
                        "user.name=Kipivo Runner",
                        "-c",
                        "user.email=runner@kipivo.local",
                        "commit",
                        "-m",
                        message,
                    ],
                )?;
                true
            } else {
                false
            };
            let commit_sha = git_stdout(worktree_path, &["rev-parse", "HEAD"])?;
            Ok(json!({ "commitSha": commit_sha, "committed": committed }).to_string())
        }
        "bash" | "shell" if !bot => {
            let cmd = args
                .get("cmd")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing cmd".to_string())?;
            let output = run_shell_command(worktree_path, cmd)?;
            Ok(shell_result(output))
        }
        other => Err(format!("unsupported tool: {other}")),
    }
}

pub fn restore_checkpoint(worktree_path: &Path, commit_sha: &str) -> Result<(), String> {
    if commit_sha.starts_with('-') {
        return Err("Invalid Git revision".into());
    }
    git_stdout(worktree_path, &["reset", "--hard", commit_sha])?;
    Ok(())
}

// Build the same tree as review.ts without modifying the user's staging area.
pub fn review_tree(worktree: &Path) -> Result<String, String> {
    let index = PathBuf::from(git_stdout(
        worktree,
        &["rev-parse", "--path-format=absolute", "--git-path", "index"],
    )?);
    let temp = index.with_extension(format!("review-{}", std::process::id()));
    fs::copy(&index, &temp).map_err(|e| e.to_string())?;
    let git = |args: &[&str]| -> Result<String, String> {
        let mut child = git_command();
        child
            .current_dir(worktree)
            .env("GIT_INDEX_FILE", &temp)
            .args(args);
        let output = child.managed_output().map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("unable to snapshot worktree".into());
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    };
    let result = git(&["add", "-A"]).and_then(|_| git(&["write-tree"]));
    let _ = fs::remove_file(temp);
    result
}

pub fn merge_worktree_branch(
    root_path: &Path,
    worktree_path: &Path,
    branch_name: &str,
    strategy: MergeStrategy,
    expected_head_sha: &str,
    digest: &str,
) -> Result<String, String> {
    let current_head = git_stdout(root_path, &["rev-parse", "HEAD"])?;
    if current_head != expected_head_sha {
        return Err(format!(
            "HEAD mismatch: expected {expected_head_sha}, actual {current_head}"
        ));
    }

    if review_tree(worktree_path)? != digest {
        return Err("Review is stale".into());
    }
    if !git_stdout(root_path, &["status", "--porcelain"])?.is_empty() {
        return Err("Target worktree is not clean".into());
    }
    let parent = git_stdout(worktree_path, &["rev-parse", "HEAD"])?;
    if git_stdout(worktree_path, &["symbolic-ref", "--short", "HEAD"])? != branch_name {
        return Err("Worktree branch changed".into());
    }
    // Commit the immutable tree that passed review, never a subsequent add -A.
    if git_stdout(worktree_path, &["rev-parse", "HEAD^{tree}"])? != digest {
        let next = git_stdout(
            worktree_path,
            &[
                "-c",
                "user.name=Kipivo Runner",
                "-c",
                "user.email=runner@kipivo.local",
                "commit-tree",
                digest,
                "-p",
                &parent,
                "-m",
                "kipivo: reviewed worktree",
            ],
        )?;
        git_stdout(worktree_path, &["update-ref", "HEAD", &next, &parent])?;
        git_stdout(worktree_path, &["read-tree", digest])?;
    }
    // Resolve the same immutable commit that will be passed to Git, including after rebase.
    let checked_head = || -> Result<String, String> {
        let head = git_stdout(worktree_path, &["rev-parse", "HEAD"])?;
        let tree = format!("{head}^{{tree}}");
        if git_stdout(worktree_path, &["rev-parse", &tree])? != digest
            || git_stdout(root_path, &["rev-parse", "HEAD"])? != expected_head_sha
        {
            return Err("Revision changed during merge".into());
        }
        Ok(head)
    };
    let reviewed = checked_head()?;

    match strategy {
        MergeStrategy::KeepBranch => Ok(reviewed),
        MergeStrategy::Ff => {
            git_stdout(root_path, &["merge", "--ff-only", &reviewed])?;
            git_stdout(root_path, &["rev-parse", "HEAD"])
        }
        MergeStrategy::Squash => {
            git_stdout(root_path, &["merge", "--squash", &reviewed])?;
            git_stdout(
                root_path,
                &[
                    "-c",
                    "user.name=Kipivo Runner",
                    "-c",
                    "user.email=runner@kipivo.local",
                    "commit",
                    "-m",
                    &format!("kipivo: squash merge {branch_name}"),
                ],
            )?;
            git_stdout(root_path, &["rev-parse", "HEAD"])
        }
        MergeStrategy::Rebase => {
            git_stdout(worktree_path, &["rebase", expected_head_sha])?;
            let rebased = checked_head()?;
            git_stdout(root_path, &["merge", "--ff-only", &rebased])?;
            git_stdout(root_path, &["rev-parse", "HEAD"])
        }
    }
}

fn grep_recursive(
    base_dir: &Path,
    current: &Path,
    pattern: &str,
    max_matches: usize,
    out: &mut Vec<Value>,
    bot: bool,
) -> Result<(), String> {
    if out.len() >= max_matches {
        return Ok(());
    }
    if current.is_file() {
        if current.metadata().is_ok_and(|m| files::shared(&m)) {
            return Ok(());
        }
        let Ok(content) = files::text(base_dir, current) else {
            return Ok(());
        };
        let rel = current
            .strip_prefix(base_dir)
            .unwrap_or(current)
            .to_string_lossy()
            .to_string();
        for (idx, line) in content.lines().enumerate() {
            if line.contains(pattern) {
                out.push(json!({
                    "path": rel,
                    "line": idx + 1,
                    "text": line,
                }));
                if out.len() >= max_matches {
                    break;
                }
            }
        }
        return Ok(());
    }
    if !current.is_dir() {
        return Ok(());
    }
    let mut entries = files::entries(base_dir, current).map_err(|e| e.to_string())?;
    entries.sort();
    for entry_path in entries {
        if let Some(name) = entry_path.file_name().and_then(|n| n.to_str())
            && matches!(name, ".git" | "node_modules" | "target" | ".output")
        {
            continue;
        }
        if entry_path.is_symlink()
            || (bot && files::protected(Path::new(entry_path.file_name().unwrap_or_default())))
        {
            continue;
        }
        grep_recursive(base_dir, &entry_path, pattern, max_matches, out, bot)?;
        if out.len() >= max_matches {
            break;
        }
    }
    Ok(())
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
