#![forbid(unsafe_code)]

mod files;
mod pool;
mod pty;
mod sandbox;
mod spool;
mod worktree;

use std::env;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::{atomic::Ordering, mpsc};
use std::thread;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use kipivo_wire::{
    CoreToRunnerMessage, ProjectKind, RUNNER_PROTOCOL_VERSION, ReconcileExecutionState,
    RunnerCapability, RunnerExecutionOutcome, RunnerToCoreMessage,
};
use pool::ConcurrencyPool;
use pty::PtyManager;
use serde_json::json;
use spool::{ExecutionRecord, SpoolStore};
use worktree::{
    execute_scoped_tool, merge_worktree_branch, prepare_execution_workspace, restore_checkpoint,
    run_trusted_checks,
};

struct RunnerConfig {
    runner_id: String,
    state_dir: PathBuf,
    max_concurrency: u16,
}

fn parse_args() -> RunnerConfig {
    let mut runner_id = "runner_local".to_string();
    let mut state_dir = env::temp_dir().join("kipivo-runner");
    let mut max_concurrency: u16 = 4;

    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--runner-id" => {
                if let Some(val) = args.next() {
                    runner_id = val;
                }
            }
            "--state-dir" => {
                if let Some(val) = args.next() {
                    state_dir = PathBuf::from(val);
                }
            }
            "--max-concurrency" => {
                if let Some(val) = args.next()
                    && let Ok(parsed) = val.parse::<u16>()
                {
                    max_concurrency = parsed.clamp(1, 64);
                }
            }
            "--stdio" => {}
            _ => {}
        }
    }

    // A hosting service can lower the daemon's requested concurrency, never raise it.
    if let Ok(raw) = env::var("KIPIVO_RUNNER_CONCURRENCY_LIMIT") {
        max_concurrency = max_concurrency.min(raw.parse::<u16>().unwrap_or(1).clamp(1, 64));
    }

    RunnerConfig {
        runner_id,
        state_dir,
        max_concurrency,
    }
}

fn now_iso_approx() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}

fn main() {
    // Local, explicit diagnostics run before spool creation and never start IPC.
    if env::args().nth(1).as_deref() == Some("sandbox") {
        match sandbox::diagnose(&env::args().skip(2).collect::<Vec<_>>()) {
            Ok(output) => println!("{output}"),
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(1);
            }
        }
        return;
    }
    let cfg = parse_args();
    let mut spool = SpoolStore::new(&cfg.state_dir).expect("initialize spool store");
    let mut pool = ConcurrencyPool::new(cfg.max_concurrency);
    let (tx, rx) = mpsc::channel::<RunnerToCoreMessage>();
    let mut ptys = PtyManager::new(tx.clone());

    let writer_handle = thread::spawn(move || {
        let stdout = io::stdout();
        let mut handle = stdout.lock();
        while let Ok(msg) = rx.recv() {
            if let Ok(line) = serde_json::to_string(&msg) {
                let _ = writeln!(handle, "{line}");
                let _ = handle.flush();
            }
        }
    });

    let _ = tx.send(RunnerToCoreMessage::RunnerHello {
        protocol_version: RUNNER_PROTOCOL_VERSION,
        min_supported_version: 1,
        runner_id: cfg.runner_id.clone(),
        runner_version: env!("CARGO_PKG_VERSION").to_string(),
        max_concurrency: pool.max_concurrency(),
        capabilities: vec![
            RunnerCapability::Worktree,
            RunnerCapability::Directory,
            RunnerCapability::Checks,
            RunnerCapability::Merge,
            RunnerCapability::Checkpoint,
            RunnerCapability::Pty,
            RunnerCapability::BotSandbox,
        ],
    });

    let stdin = io::stdin();
    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<CoreToRunnerMessage>(&line) else {
            continue;
        };

        let should_exit = handle_message(&cfg, &mut spool, &mut pool, &mut ptys, &tx, msg);
        if should_exit {
            break;
        }
    }

    for id in pool.drain_all() {
        if let Some(rec) = spool.get_mut(&id) {
            rec.finish();
        }
    }
    ptys.shutdown_all();
    drop(ptys);
    drop(tx);
    let _ = writer_handle.join();
}

fn tool_result(
    tx: &mpsc::Sender<RunnerToCoreMessage>,
    execution_id: String,
    call_id: String,
    started: Instant,
    result: Result<String, String>,
) {
    let _ = tx.send(RunnerToCoreMessage::ToolResult {
        execution_id,
        call_id,
        ok: result.is_ok(),
        output_json: result.unwrap_or_else(|err| json!({ "error": err }).to_string()),
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(0),
    });
}

fn handle_message(
    cfg: &RunnerConfig,
    spool: &mut SpoolStore,
    pool: &mut ConcurrencyPool,
    ptys: &mut PtyManager,
    tx: &mpsc::Sender<RunnerToCoreMessage>,
    msg: CoreToRunnerMessage,
) -> bool {
    match msg {
        CoreToRunnerMessage::ExecutionStart {
            execution_id,
            project_kind,
            environment,
            root_path,
            base_sha,
            ..
        } => {
            let validation = if let Some(rec) = spool.get(&execution_id) {
                if rec.environment != environment
                    || rec.root_path != std::path::Path::new(&root_path)
                    || rec.is_git != (project_kind == ProjectKind::Git)
                {
                    Err("Cannot change an existing execution target".into())
                } else if rec.state == ReconcileExecutionState::Running && rec.valid_target() {
                    let _ = tx.send(RunnerToCoreMessage::ExecutionAccepted {
                        execution_id,
                        worktree_path: rec.worktree_path.to_string_lossy().to_string(),
                        base_sha: rec.base_sha.clone(),
                        accepted_at: now_iso_approx(),
                    });
                    return false;
                } else {
                    Err("Cannot reopen a finished or invalid execution".into())
                }
            } else {
                environment.map_or(Ok(()), |env| {
                    let root = std::path::Path::new(&root_path);
                    if root.canonicalize().ok().as_deref() != Some(root)
                        || root.join(".git").is_symlink()
                        || root.join(".git").is_dir() != (project_kind == ProjectKind::Git)
                    {
                        return Err("Unsafe Bot target".into());
                    }
                    sandbox::validate(env)
                })
            };
            if let Err(err) = validation.and_then(|_| pool.try_acquire(&execution_id)) {
                let _ = tx.send(RunnerToCoreMessage::ExecutionCompleted {
                    execution_id,
                    outcome: RunnerExecutionOutcome::Failed,
                    head_sha: None,
                    error_message: Some(err),
                    completed_at: now_iso_approx(),
                });
                return false;
            }
            let root = PathBuf::from(&root_path);
            match prepare_execution_workspace(
                &cfg.state_dir,
                &execution_id,
                project_kind,
                &root,
                base_sha.as_deref(),
            ) {
                Ok(prepared) => {
                    let wt_str = prepared.worktree_path.to_string_lossy().to_string();
                    spool.register_execution(ExecutionRecord {
                        execution_id: execution_id.clone(),
                        root_path: root,
                        worktree_path: prepared.worktree_path,
                        branch_name: prepared.branch_name,
                        base_sha: prepared.base_sha.clone(),
                        is_git: project_kind == ProjectKind::Git,
                        environment,
                        busy: Default::default(),
                        cancelled: Default::default(),
                        state: ReconcileExecutionState::Running,
                        last_spool_seq: 0,
                    });
                    let _ = tx.send(RunnerToCoreMessage::ExecutionAccepted {
                        execution_id,
                        worktree_path: wt_str,
                        base_sha: prepared.base_sha,
                        accepted_at: now_iso_approx(),
                    });
                }
                Err(err) => {
                    pool.release(&execution_id);
                    let _ = tx.send(RunnerToCoreMessage::ExecutionCompleted {
                        execution_id,
                        outcome: RunnerExecutionOutcome::Failed,
                        head_sha: None,
                        error_message: Some(err),
                        completed_at: now_iso_approx(),
                    });
                }
            }
            false
        }
        CoreToRunnerMessage::ExecutionRelease { execution_id } => {
            pool.release(&execution_id);
            if let Some(rec) = spool.get_mut(&execution_id) {
                rec.finish();
            }
            false
        }
        CoreToRunnerMessage::ExecutionCancel { execution_id, .. } => {
            pool.release(&execution_id);
            if let Some(rec) = spool.get_mut(&execution_id) {
                rec.finish();
            }
            let _ = tx.send(RunnerToCoreMessage::ExecutionCompleted {
                execution_id,
                outcome: RunnerExecutionOutcome::Cancelled,
                head_sha: None,
                error_message: None,
                completed_at: now_iso_approx(),
            });
            false
        }
        CoreToRunnerMessage::ApprovalResolved { .. } => false,
        CoreToRunnerMessage::ToolExec {
            execution_id,
            call_id,
            tool_name,
            arguments_json,
            timeout_ms,
        } => {
            let started = Instant::now();
            let result = match spool.get(&execution_id) {
                None => Err(format!("unknown execution: {execution_id}")),
                Some(rec)
                    if rec.environment.is_some()
                        && rec.state != ReconcileExecutionState::Running =>
                {
                    Err("Sandbox execution is no longer active".into())
                }
                Some(rec) if rec.busy.load(Ordering::Acquire) => {
                    Err("A sandbox command is already running".into())
                }
                Some(rec) if !rec.valid_target() => Err("Unsafe execution root".into()),
                Some(rec)
                    if !rec.is_git
                        && matches!(tool_name.as_str(), "git_diff" | "checkpoint_create") =>
                {
                    Err("Git tools require a managed worktree".into())
                }
                Some(rec) => {
                    if let Some(env) = rec.environment
                        && matches!(tool_name.as_str(), "bash" | "shell")
                    {
                        // Keep the message loop responsive to cancellation and other executions.
                        let tx = tx.clone();
                        let target = rec.worktree_path.clone();
                        let cancelled = rec.cancelled.clone();
                        let busy = rec.busy.clone();
                        busy.store(true, Ordering::Release);
                        thread::spawn(move || {
                            let result = worktree::execute_bot_shell(
                                &target,
                                &arguments_json,
                                env,
                                timeout_ms,
                                &cancelled,
                            );
                            busy.store(false, Ordering::Release);
                            tool_result(&tx, execution_id, call_id, started, result);
                        });
                        return false;
                    }
                    execute_scoped_tool(
                        &rec.worktree_path,
                        &tool_name,
                        &arguments_json,
                        rec.environment.is_some(),
                    )
                }
            };
            tool_result(tx, execution_id, call_id, started, result);
            false
        }
        CoreToRunnerMessage::CheckRun {
            execution_id,
            check_id,
            digest,
            base_sha,
        } => {
            let outcome = (|| -> Result<bool, String> {
                let rec = spool.get(&execution_id).ok_or("Unknown execution")?;
                if !rec.is_git
                    || !rec.valid_target()
                    || rec.busy.load(Ordering::Acquire)
                    || base_sha != rec.base_sha
                    || worktree::review_tree(&rec.worktree_path)? != digest
                {
                    return Err("Review changed".into());
                }
                let results = run_trusted_checks(
                    &rec.root_path,
                    &rec.worktree_path,
                    true,
                    rec.base_sha.as_deref(),
                    rec.environment,
                )?;
                if worktree::review_tree(&rec.worktree_path)? != digest {
                    return Err("Files changed during checks".into());
                }
                Ok(results.is_empty())
            })();
            // Never spool shell output, which may contain source or credentials.
            let kind = if outcome.is_ok() {
                "check.completed"
            } else {
                "check.failed"
            };
            let payload =
                json!({"checkId":check_id,"ok":outcome.is_ok(),"unconfigured":outcome==Ok(true)});
            let seq = spool
                .append_event(&execution_id, kind, &payload)
                .unwrap_or(1);
            let _ = tx.send(RunnerToCoreMessage::ExecutionEvent {
                execution_id,
                spool_seq: seq,
                at: now_iso_approx(),
                kind: kind.to_string(),
                payload_json: payload.to_string(),
            });
            false
        }
        CoreToRunnerMessage::MergeExecute {
            execution_id,
            strategy,
            expected_head_sha,
            digest,
        } => {
            let merged = match spool.get(&execution_id) {
                Some(rec) if !rec.valid_target() || rec.busy.load(Ordering::Acquire) => {
                    Err("Unsafe or busy worktree".into())
                }
                Some(rec) => match &rec.branch_name {
                    Some(branch) => merge_worktree_branch(
                        &rec.root_path,
                        &rec.worktree_path,
                        branch,
                        strategy,
                        &expected_head_sha,
                        &digest,
                    ),
                    None => Err("merge requires git worktree execution".to_string()),
                },
                None => Err(format!("unknown execution: {execution_id}")),
            };
            match merged {
                Ok(head_sha) => {
                    pool.release(&execution_id);
                    if let Some(rec) = spool.get_mut(&execution_id) {
                        rec.finish();
                    }
                    let _ = tx.send(RunnerToCoreMessage::ExecutionCompleted {
                        execution_id,
                        outcome: RunnerExecutionOutcome::Succeeded,
                        head_sha: Some(head_sha),
                        error_message: None,
                        completed_at: now_iso_approx(),
                    });
                }
                Err(err) => {
                    let _ = tx.send(RunnerToCoreMessage::ExecutionCompleted {
                        execution_id,
                        outcome: RunnerExecutionOutcome::Failed,
                        head_sha: None,
                        error_message: Some(err),
                        completed_at: now_iso_approx(),
                    });
                }
            }
            false
        }
        CoreToRunnerMessage::CheckpointRestore {
            execution_id,
            commit_sha,
            ..
        } => {
            let restored = match spool.get(&execution_id) {
                Some(rec) if !rec.is_git => Err("Checkpoint requires managed Git worktree".into()),
                Some(rec) => restore_checkpoint(&rec.worktree_path, &commit_sha),
                None => Err(format!("unknown execution: {execution_id}")),
            };
            let payload = match restored {
                Ok(()) => json!({ "ok": true, "commitSha": commit_sha }),
                Err(err) => json!({ "ok": false, "error": err }),
            };
            let seq = spool
                .append_event(&execution_id, "checkpoint.restored", &payload)
                .unwrap_or(1);
            let _ = tx.send(RunnerToCoreMessage::ExecutionEvent {
                execution_id,
                spool_seq: seq,
                at: now_iso_approx(),
                kind: "checkpoint.restored".to_string(),
                payload_json: payload.to_string(),
            });
            false
        }
        CoreToRunnerMessage::PtyOpen {
            pty_id,
            execution_id,
            cwd,
            cols,
            rows,
            command,
            ..
        } => {
            if execution_id
                .as_deref()
                .is_some_and(|id| spool.get(id).is_none_or(|rec| rec.environment.is_some()))
            {
                return false;
            }
            let _ = ptys.open(pty_id, &PathBuf::from(cwd), cols, rows, command);
            false
        }
        CoreToRunnerMessage::PtyWrite {
            pty_id,
            data_base64,
        } => {
            let _ = ptys.write(&pty_id, &data_base64);
            false
        }
        CoreToRunnerMessage::PtyResize { pty_id, cols, rows } => {
            let _ = ptys.resize(&pty_id, cols, rows);
            false
        }
        CoreToRunnerMessage::PtySignal { pty_id, signal } => {
            let _ = ptys.signal(&pty_id, signal);
            false
        }
        CoreToRunnerMessage::PtySnapshotRequest { pty_id } => {
            if let Ok(snapshot) = ptys.snapshot(&pty_id) {
                let _ = tx.send(snapshot);
            }
            false
        }
        CoreToRunnerMessage::PtyClose { pty_id } => {
            ptys.close(&pty_id);
            false
        }
        CoreToRunnerMessage::ExecutionReconcile {
            execution_ids,
            workspaces,
        } => {
            // Reattach existing worktrees only. Never recreate files or restart tools here.
            for workspace in workspaces {
                let id = workspace.execution_id;
                let root_path = PathBuf::from(workspace.root_path);
                let worktree_path = PathBuf::from(workspace.worktree_path);
                let is_git = workspace.base_sha.is_some();
                let expected = if is_git {
                    cfg.state_dir.join("worktrees").join(&id)
                } else {
                    root_path.clone()
                };
                if spool.get(&id).is_some()
                    || worktree_path != expected
                    || !worktree_path.is_dir()
                    || worktree_path.is_symlink()
                    || root_path.is_symlink()
                    || id.is_empty()
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                    || (workspace.resume
                        && workspace
                            .environment
                            .is_some_and(|env| sandbox::validate(env).is_err()))
                {
                    continue;
                }
                let state = if workspace.resume {
                    if pool.try_acquire(&id).is_err() {
                        continue;
                    }
                    ReconcileExecutionState::Running
                } else {
                    ReconcileExecutionState::Completed
                };
                spool.register_execution(ExecutionRecord {
                    branch_name: is_git.then(|| format!("kipivo/{id}")),
                    execution_id: id,
                    root_path,
                    worktree_path,
                    base_sha: workspace.base_sha,
                    is_git,
                    environment: workspace.environment,
                    busy: Default::default(),
                    cancelled: Default::default(),
                    state,
                    last_spool_seq: 0,
                });
            }
            let entries = spool.reconcile(&execution_ids);
            let _ = tx.send(RunnerToCoreMessage::ExecutionReconcileResult { entries });
            false
        }
        CoreToRunnerMessage::RunnerShutdown { .. } => {
            for exec_id in pool.drain_all() {
                if let Some(rec) = spool.get_mut(&exec_id) {
                    rec.finish();
                }
            }
            ptys.shutdown_all();
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;
    use std::time::Duration;

    fn temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!("kipivo-runner-{name}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn git(cwd: &PathBuf, args: &[&str]) -> String {
        let out = Command::new("git")
            .args(args)
            .current_dir(cwd)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    #[test]
    fn worktree_enforces_base_sha_checks_path_confinement_and_squash_merge() {
        let root = temp_dir("git");
        let state = temp_dir("state");
        git(&root, &["init", "-b", "main"]);
        fs::write(
            root.join(".kipivo.toml"),
            "[checks]\ncommands = [\"echo trusted-base-check\"]\n",
        )
        .unwrap();
        fs::write(root.join("README.md"), "hello\n").unwrap();
        git(&root, &["add", "-A"]);
        git(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@kipivo.local",
                "commit",
                "-m",
                "init",
            ],
        );
        let base_sha = git(&root, &["rev-parse", "HEAD"]);

        let prepared =
            prepare_execution_workspace(&state, "exec_1", ProjectKind::Git, &root, Some(&base_sha))
                .unwrap();

        // Attempt to tamper with .kipivo.toml inside the worktree; trusted check must still use base_sha!
        fs::write(
            prepared.worktree_path.join(".kipivo.toml"),
            "[checks]\ncommands = [\"exit 1\"]\n",
        )
        .unwrap();

        let checks =
            run_trusted_checks(&root, &prepared.worktree_path, true, Some(&base_sha), None)
                .unwrap();
        assert_eq!(checks.len(), 1);
        assert_eq!(checks[0]["ok"], json!(true));

        // Path traversal must be rejected.
        let escape = execute_scoped_tool(
            &prepared.worktree_path,
            "read",
            r#"{"path":"../../etc/passwd"}"#,
            false,
        );
        assert!(escape.is_err());

        // Scoped write, edit, grep, git_diff, and checkpoint_create succeed and merge cleanly via squash.
        execute_scoped_tool(
            &prepared.worktree_path,
            "write",
            r#"{"path":"feature.txt","content":"built-in-worktree\n"}"#,
            false,
        )
        .unwrap();

        execute_scoped_tool(
            &prepared.worktree_path,
            "edit",
            r#"{"path":"README.md","target":"hello","replacement":"hello-kipivo"}"#,
            false,
        )
        .unwrap();

        let grep_raw = execute_scoped_tool(
            &prepared.worktree_path,
            "grep",
            r#"{"pattern":"hello-kipivo"}"#,
            false,
        )
        .unwrap();
        let grep_val: serde_json::Value = serde_json::from_str(&grep_raw).unwrap();
        assert_eq!(grep_val["matches"].as_array().unwrap().len(), 1);

        let diff_raw =
            execute_scoped_tool(&prepared.worktree_path, "git_diff", r#"{}"#, false).unwrap();
        let diff_val: serde_json::Value = serde_json::from_str(&diff_raw).unwrap();
        assert!(diff_val["diff"].as_str().unwrap().contains("+hello-kipivo"));

        let cp_raw = execute_scoped_tool(
            &prepared.worktree_path,
            "checkpoint_create",
            r#"{"message":"wave3 checkpoint"}"#,
            false,
        )
        .unwrap();
        let cp_val: serde_json::Value = serde_json::from_str(&cp_raw).unwrap();
        assert_eq!(cp_val["committed"], json!(true));
        assert_ne!(cp_val["commitSha"].as_str().unwrap(), base_sha);

        let merged_sha = merge_worktree_branch(
            &root,
            &prepared.worktree_path,
            prepared.branch_name.as_deref().unwrap(),
            kipivo_wire::MergeStrategy::Squash,
            &base_sha,
            &worktree::review_tree(&prepared.worktree_path).unwrap(),
        )
        .unwrap();
        assert_ne!(merged_sha, base_sha);
        assert_eq!(
            fs::read_to_string(root.join("feature.txt")).unwrap(),
            "built-in-worktree\n"
        );

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn rebase_requires_review_if_it_changes_the_checked_tree() {
        let root = temp_dir("rebase");
        let state = temp_dir("state");
        git(&root, &["init", "-b", "main"]);
        git(&root, &["config", "user.name", "Test"]);
        git(&root, &["config", "user.email", "test@kipivo.local"]);
        git(&root, &["commit", "--allow-empty", "-m", "base"]);
        let run = prepare_execution_workspace(&state, "exec_rebase", ProjectKind::Git, &root, None)
            .unwrap();
        fs::write(run.worktree_path.join("feature.txt"), "reviewed").unwrap();
        let digest = worktree::review_tree(&run.worktree_path).unwrap();
        fs::write(root.join("target.txt"), "other change").unwrap();
        git(&root, &["add", "target.txt"]);
        git(&root, &["commit", "-m", "advance target"]);
        let target = git(&root, &["rev-parse", "HEAD"]);
        let merge = |tree: &str| {
            merge_worktree_branch(
                &root,
                &run.worktree_path,
                run.branch_name.as_deref().unwrap(),
                kipivo_wire::MergeStrategy::Rebase,
                &target,
                tree,
            )
        };
        assert_eq!(merge(&digest).unwrap_err(), "Revision changed during merge");
        assert_eq!(git(&root, &["rev-parse", "HEAD"]), target);
        assert!(!root.join("feature.txt").exists());
        let fresh = worktree::review_tree(&run.worktree_path).unwrap();
        assert_ne!(fresh, digest);
        merge(&fresh).unwrap();
        assert_eq!(git(&root, &["rev-parse", "HEAD^{tree}"]), fresh);
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&state);
    }

    #[test]
    fn pty_manager_produces_headless_vt_snapshot() {
        let dir = temp_dir("pty");
        let (tx, rx) = mpsc::channel();
        let mut mgr = PtyManager::new(tx);

        #[cfg(not(windows))]
        let cmd = Some(vec![
            "/bin/sh".to_string(),
            "-c".to_string(),
            "printf 'KIPIVO_PTY_READY\\n'; sleep 2".to_string(),
        ]);
        #[cfg(windows)]
        let cmd = Some(vec![
            "cmd.exe".to_string(),
            "/C".to_string(),
            "echo KIPIVO_PTY_READY".to_string(),
        ]);

        assert!(mgr.open("empty".into(), &dir, 0, 24, cmd.clone()).is_err());
        mgr.open("pty_1".to_string(), &dir, 80, 24, cmd).unwrap();
        assert!(mgr.resize("pty_1", 100, 0).is_err());
        assert!(matches!(
            mgr.snapshot("pty_1"),
            Ok(RunnerToCoreMessage::PtySnapshot {
                cols: 80,
                rows: 24,
                ..
            })
        ));
        mgr.resize("pty_1", 100, 30).unwrap();
        assert!(matches!(
            mgr.snapshot("pty_1"),
            Ok(RunnerToCoreMessage::PtySnapshot {
                cols: 100,
                rows: 30,
                ..
            })
        ));

        let deadline = Instant::now() + Duration::from_secs(3);
        let mut saw_ready = false;
        while Instant::now() < deadline {
            let _ = rx.recv_timeout(Duration::from_millis(50));
            if let Ok(RunnerToCoreMessage::PtySnapshot { screen_text, .. }) = mgr.snapshot("pty_1")
                && screen_text.contains("KIPIVO_PTY_READY")
            {
                saw_ready = true;
                break;
            }
        }
        assert!(saw_ready, "expected headless VT snapshot to contain marker");
        mgr.shutdown_all();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bare_metal_concurrency_pool_enforces_limits_and_releases_on_cancel_and_shutdown() {
        let state = temp_dir("pool-state");
        let work_dir = temp_dir("pool-work");
        let cfg = RunnerConfig {
            runner_id: "runner_factory".to_string(),
            state_dir: state.clone(),
            max_concurrency: 2,
        };
        let mut spool = SpoolStore::new(&state).unwrap();
        let mut pool = ConcurrencyPool::new(cfg.max_concurrency);
        let (tx, rx) = mpsc::channel();
        let mut ptys = PtyManager::new(tx.clone());

        assert_eq!(pool.max_concurrency(), 2);

        for i in 1..=2 {
            let should_exit = handle_message(
                &cfg,
                &mut spool,
                &mut pool,
                &mut ptys,
                &tx,
                CoreToRunnerMessage::ExecutionStart {
                    execution_id: format!("exec_{i}"),
                    workspace_id: "ws_1".to_string(),
                    run_id: format!("run_{i}"),
                    project_kind: ProjectKind::Directory,
                    root_path: work_dir.to_string_lossy().to_string(),
                    base_sha: None,
                    environment: None,
                    executor_mode: kipivo_wire::ExecutorMode::Api,
                    command: None,
                },
            );
            assert!(!should_exit);
            assert!(matches!(
                rx.try_recv().unwrap(),
                RunnerToCoreMessage::ExecutionAccepted { .. }
            ));
        }
        assert_eq!(pool.active_count(), 2);

        // 3rd concurrent execution hits bounded backpressure cleanly
        let _ = handle_message(
            &cfg,
            &mut spool,
            &mut pool,
            &mut ptys,
            &tx,
            CoreToRunnerMessage::ExecutionStart {
                execution_id: "exec_3".to_string(),
                workspace_id: "ws_1".to_string(),
                run_id: "run_3".to_string(),
                project_kind: ProjectKind::Directory,
                root_path: work_dir.to_string_lossy().to_string(),
                base_sha: None,
                environment: None,
                executor_mode: kipivo_wire::ExecutorMode::Api,
                command: None,
            },
        );
        match rx.try_recv().unwrap() {
            RunnerToCoreMessage::ExecutionCompleted {
                execution_id,
                outcome,
                error_message,
                ..
            } => {
                assert_eq!(execution_id, "exec_3");
                assert_eq!(outcome, RunnerExecutionOutcome::Failed);
                assert!(
                    error_message
                        .unwrap_or_default()
                        .contains("concurrency limit reached")
                );
            }
            other => panic!("expected ExecutionCompleted failed, got {other:?}"),
        }

        // Cancelling exec_1 frees a slot
        let _ = handle_message(
            &cfg,
            &mut spool,
            &mut pool,
            &mut ptys,
            &tx,
            CoreToRunnerMessage::ExecutionCancel {
                execution_id: "exec_1".to_string(),
                reason: Some("slot free".to_string()),
            },
        );
        let _ = rx.try_recv().unwrap();
        assert_eq!(pool.active_count(), 1);

        // Explicit RunnerShutdown drains all remaining slots cleanly
        let exited = handle_message(
            &cfg,
            &mut spool,
            &mut pool,
            &mut ptys,
            &tx,
            CoreToRunnerMessage::RunnerShutdown {
                reason: "test shutdown".to_string(),
                grace_period_ms: 1000,
            },
        );
        assert!(exited);
        assert_eq!(pool.active_count(), 0);

        let _ = fs::remove_dir_all(&state);
        let _ = fs::remove_dir_all(&work_dir);
    }
}
