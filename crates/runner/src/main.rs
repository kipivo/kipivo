#![forbid(unsafe_code)]

mod files;
mod pool;
mod pty;
mod sandbox;
mod spool;
mod worktree;

mod process;
mod runtime;
mod transport;
mod workers;
use std::{
    env,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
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
    transport::run(parse_args());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{pty::PtyManager, runtime::Runtime, worktree::*};
    use kipivo_wire::{
        CoreToRunnerMessage, ProjectKind, RunnerExecutionOutcome, RunnerToCoreMessage,
    };
    use serde_json::json;
    use std::fs;
    use std::process::Command;
    use std::time::Duration;
    use std::{
        path::PathBuf,
        time::{Instant, SystemTime, UNIX_EPOCH},
    };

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

        let checks = run_trusted_checks(
            &root,
            &prepared.worktree_path,
            true,
            Some(&base_sha),
            None,
            &std::sync::atomic::AtomicBool::new(false),
        )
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
        let (tx, rx) = crossbeam_channel::bounded(128);
        let mut mgr = PtyManager::new(tx.clone(), tx);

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
        let (tx, rx) = crossbeam_channel::bounded(128);
        let mut runtime = Runtime::new(&cfg, tx.clone(), tx);
        assert_eq!(runtime.pool.max_concurrency(), 2);

        for i in 1..=2 {
            runtime.handle(CoreToRunnerMessage::ExecutionStart {
                execution_id: format!("exec_{i}"),
                workspace_id: "ws_1".to_string(),
                run_id: format!("run_{i}"),
                project_kind: ProjectKind::Directory,
                root_path: work_dir.to_string_lossy().to_string(),
                base_sha: None,
                environment: None,
                executor_mode: kipivo_wire::ExecutorMode::Api,
                command: None,
            });
            let done = runtime
                .workers
                .done
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
            runtime.complete(done);
            assert!(matches!(
                rx.try_recv().unwrap(),
                RunnerToCoreMessage::ExecutionAccepted { .. }
            ));
        }
        assert_eq!(runtime.pool.active_count(), 2);

        // 3rd concurrent execution hits bounded backpressure cleanly
        runtime.handle(CoreToRunnerMessage::ExecutionStart {
            execution_id: "exec_3".to_string(),
            workspace_id: "ws_1".to_string(),
            run_id: "run_3".to_string(),
            project_kind: ProjectKind::Directory,
            root_path: work_dir.to_string_lossy().to_string(),
            base_sha: None,
            environment: None,
            executor_mode: kipivo_wire::ExecutorMode::Api,
            command: None,
        });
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
        runtime.handle(CoreToRunnerMessage::ExecutionCancel {
            execution_id: "exec_1".to_string(),
            reason: Some("slot free".to_string()),
        });
        let _ = rx.try_recv().unwrap();
        assert_eq!(runtime.pool.active_count(), 1);

        // Explicit RunnerShutdown drains all remaining slots cleanly
        runtime.handle(CoreToRunnerMessage::RunnerShutdown {
            reason: "test shutdown".to_string(),
            grace_period_ms: 1000,
        });

        assert_eq!(runtime.pool.active_count(), 0);

        let _ = fs::remove_dir_all(&state);
        let _ = fs::remove_dir_all(&work_dir);
    }
}
