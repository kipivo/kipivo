use super::*;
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
