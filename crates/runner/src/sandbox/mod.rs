//! The Core supplies a trusted target and environment after policy/approval.
//! Untrusted commands run only in a disposable snapshot, never in that target.
mod diagnostics;
mod docker;
mod snapshot;

pub use diagnostics::diagnose;
use kipivo_wire::BotEnvironment;
use snapshot::Snapshot;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

pub fn validate(environment: BotEnvironment) -> Result<(), String> {
    if !cfg!(unix) {
        return Err("Bot execution requires a Unix runner".into());
    }
    match environment {
        BotEnvironment::Local => {
            let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
            let workspace = temp.path().canonicalize().map_err(|e| e.to_string())?;
            let budget = Budget {
                deadline: Instant::now() + Duration::from_secs(3),
                cancelled: &AtomicBool::new(false),
            };
            match local_run(&workspace, "exit 0", &budget) {
                Ok(output) if output.status.success() => Ok(()),
                _ => Err("Local sandbox unavailable. Requires macOS sandbox-exec or Linux bubblewrap with user namespaces".into()),
            }
        }
        BotEnvironment::Remote | BotEnvironment::Container => docker::validate(environment),
    }
}

fn local_run(workspace: &Path, script: &str, budget: &Budget<'_>) -> Result<Output, String> {
    budget.execute(&mut local(workspace)?, Some(script))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn local_command(program: &str, workspace: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", "/nonexistent")
        .current_dir(workspace);
    command
}

pub fn run(
    target: &Path,
    script: &str,
    environment: BotEnvironment,
    timeout_ms: Option<u64>,
    cancelled: &AtomicBool,
) -> Result<Output, String> {
    let budget = Budget {
        deadline: Instant::now()
            + Duration::from_millis(timeout_ms.unwrap_or(120_000).min(600_000)),
        cancelled,
    };
    budget.check()?;
    let before = Snapshot::capture(target, false).map_err(|e| e.to_string())?;
    let (output, after) = match environment {
        BotEnvironment::Local => {
            let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
            let workspace = temp.path().canonicalize().map_err(|e| e.to_string())?;
            before.materialize(&workspace).map_err(|e| e.to_string())?;
            let out = local_run(&workspace, script, &budget)?;
            let after = Snapshot::capture(&workspace, true).map_err(|e| e.to_string())?;
            (out, after)
        }
        BotEnvironment::Container | BotEnvironment::Remote => {
            docker::run(environment, &before, script, &budget)?
        }
    };
    budget.check()?;
    if output.status.success() {
        after.apply(&before, target).map_err(|e| e.to_string())?;
    }
    Ok(output)
}

#[cfg(target_os = "macos")]
fn local(workspace: &Path) -> Result<Command, String> {
    let node = std::env::current_exe()
        .ok()
        .and_then(|exe| bundled_node(&exe));
    mac_shell(workspace, node.as_deref())
}

#[cfg(target_os = "macos")]
fn bundled_node(exe: &Path) -> Option<std::path::PathBuf> {
    let bin = exe.parent()?;
    if !bin.ends_with("Contents/MacOS") || bin.parent()?.parent()?.extension()? != "app" {
        return None;
    }
    let node = bin.join("node");
    // Never discover a runtime from the project, host PATH or a symlink.
    (node.symlink_metadata().ok()?.is_file() && !bin.to_str()?.contains(':')).then_some(node)
}

#[cfg(target_os = "macos")]
fn mac_shell(workspace: &Path, node: Option<&Path>) -> Result<Command, String> {
    // The path is a profile parameter, never interpolated in SBPL.
    const PROFILE: &str = r#"
        (version 1)
        (deny default)
        (allow process-fork sysctl-read)
        (allow process-exec (subpath "/bin") (subpath "/usr/bin") (subpath (param "WORK")))
        (allow file-read* file-map-executable
            (literal "/") (literal "/private/var/select/sh")
            (literal "/dev/null") (literal "/dev/urandom")
            (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/lib")
            (subpath "/usr/share") (subpath "/System/Library")
            (subpath (param "WORK")))
        (allow file-write* (subpath (param "WORK")) (literal "/dev/null"))
    "#;
    let mut command = local_command("/usr/bin/sandbox-exec", workspace);
    let mut profile = PROFILE.to_string();
    command
        .arg("-D")
        .arg(format!("WORK={}", workspace.display()));
    if let Some(node) = node {
        let bin = node.parent().ok_or("Invalid runtime path")?;
        command.env("PATH", format!("/usr/bin:/bin:{}", bin.display()));
        command.arg("-D").arg(format!("NODE={}", node.display()));
        profile.push_str(
            r#"(allow process-exec file-read* file-map-executable (literal (param "NODE")))"#,
        );
        // Node resolves the entry point with lstat on each ancestor. Grant only
        // metadata on those directories, never their contents or siblings.
        for (i, dir) in workspace.ancestors().skip(1).enumerate() {
            command.arg("-D").arg(format!("P{i}={}", dir.display()));
            profile.push_str(&format!(
                r#"(allow file-read-metadata (literal (param "P{i}")))"#
            ));
        }
    }
    command.args(["-p", &profile, "/bin/sh", "-s"]);
    Ok(command)
}

#[cfg(target_os = "linux")]
fn local(workspace: &Path) -> Result<Command, String> {
    let mut command = local_command("/usr/bin/bwrap", workspace);
    command.args([
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--cap-drop",
        "ALL",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
    ]);
    for system in [
        "/usr/bin",
        "/usr/lib",
        "/usr/lib64",
        "/usr/share",
        "/bin",
        "/lib",
        "/lib64",
        "/etc/ld.so.cache",
    ] {
        command.args(["--ro-bind-try", system, system]);
    }
    command
        .arg("--bind")
        .arg(workspace)
        .args(["/work", "--chdir", "/work", "/bin/sh", "-s"]);
    Ok(command)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn local(_: &Path) -> Result<Command, String> {
    Err("No local sandbox on this platform".into())
}

struct Budget<'a> {
    deadline: Instant,
    cancelled: &'a AtomicBool,
}

fn drain(mut pipe: impl Read, limit: u64) -> Vec<u8> {
    let mut bytes = Vec::new();
    let _ = pipe.by_ref().take(limit).read_to_end(&mut bytes);
    let _ = std::io::copy(&mut pipe, &mut std::io::sink());
    bytes
}

impl Budget<'_> {
    fn check(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::Acquire) {
            return Err("Sandbox cancelled".into());
        }
        if Instant::now() >= self.deadline {
            return Err("Sandbox timed out".into());
        }
        Ok(())
    }

    fn execute(&self, cmd: &mut Command, script: Option<&str>) -> Result<Output, String> {
        self.pipe(cmd, script.map(|s| s.as_bytes().to_vec()), 256 * 1024)
    }

    fn pipe(
        &self,
        cmd: &mut Command,
        input: Option<Vec<u8>>,
        limit: u64,
    ) -> Result<Output, String> {
        self.check()?;
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to launch sandbox: {e}"))?;
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let stdout = thread::spawn(move || drain(stdout, limit));
        let stderr = thread::spawn(move || drain(stderr, 256 * 1024));
        if let Some(mut stdin) = child.stdin.take() {
            let payload = input.unwrap_or_default();
            thread::spawn(move || {
                let _ = stdin.write_all(&payload);
            });
        }
        let result = loop {
            if let Err(err) = self.check() {
                break Err(err);
            }
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) => thread::sleep(Duration::from_millis(10)),
                Err(err) => break Err(err.to_string()),
            }
        };
        // Also reap commands left running in the shell's process group.
        #[cfg(unix)]
        {
            use nix::{
                sys::signal::{Signal, killpg},
                unistd::Pid,
            };
            let _ = killpg(Pid::from_raw(child.id() as i32), Signal::SIGKILL);
        }
        if result.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let status = result?;
        while !stdout.is_finished() || !stderr.is_finished() {
            self.check()?;
            thread::sleep(Duration::from_millis(10));
        }
        Ok(Output {
            status,
            stdout: stdout.join().unwrap_or_default(),
            stderr: stderr.join().unwrap_or_default(),
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::worktree::execute_scoped_tool;
    use serde_json::json;
    use std::fs;
    use std::os::unix::fs::symlink;

    fn exercise(environment: BotEnvironment) {
        let target = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let protected = other.path().join("read-only");
        fs::write(&protected, "protected").unwrap();
        fs::write(target.path().join(".git"), "gitdir: example").unwrap();
        fs::write(target.path().join(".env"), "test environment").unwrap();
        fs::write(target.path().join("remove-me"), "file").unwrap();
        symlink(other.path(), target.path().join("other")).unwrap();
        fs::hard_link(&protected, target.path().join("linked")).unwrap();

        let script = format!(
            r#"
            set -e
            test ! -e .git && test ! -e .env && test ! -e linked && test ! -e other || exit 3
            if cat '{}' >/dev/null 2>&1; then exit 4; fi
            if (echo unsafe > '{}') 2>/dev/null; then exit 5; fi
            mkdir -p nested
            printf reviewed > nested/result.txt
            rm remove-me
            cat nested/result.txt
        "#,
            protected.display(),
            protected.display()
        );
        let call = |script: &str| {
            run(
                target.path(),
                script,
                environment,
                Some(30_000),
                &AtomicBool::new(false),
            )
        };
        let out = call(&script).unwrap();
        assert!(out.status.success(), "{out:?}");
        assert_eq!(out.stdout, b"reviewed");
        assert_eq!(
            fs::read(target.path().join("nested/result.txt")).unwrap(),
            b"reviewed"
        );
        assert!(!target.path().join("remove-me").exists());
        assert!(call("ln -s / new-link").is_err());
        assert!(call("echo unsafe > linked").is_err());
        assert!(call("echo unsafe > .git").is_err());
        assert!(call("echo unsafe > .env").is_err());
        assert!(
            !call("echo discarded > nested/result.txt; exit 4")
                .unwrap()
                .status
                .success()
        );
        assert_eq!(
            fs::read(target.path().join("nested/result.txt")).unwrap(),
            b"reviewed"
        );
        assert_eq!(fs::read(protected).unwrap(), b"protected");
        assert_eq!(
            fs::read(target.path().join(".git")).unwrap(),
            b"gitdir: example"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn bundled_node_can_run_tests_without_opening_adjacent_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let bin = root.join("Test App.app/Contents/MacOS");
        let work = root.join("work");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir(&work).unwrap();
        let exe = bin.join("kipivod");
        let node = bin.join("node");
        let installed = Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        assert!(installed.status.success());
        let path = String::from_utf8(installed.stdout).unwrap();
        symlink(path.trim(), &node).unwrap();
        assert!(bundled_node(&exe).is_none());
        fs::remove_file(&node).unwrap();
        fs::copy(path.trim(), &node).unwrap();
        assert_eq!(bundled_node(&exe), Some(node.clone()));
        fs::write(&exe, "private").unwrap();
        fs::write(root.join("private"), "private").unwrap();
        fs::write(
            work.join("test.mjs"),
            r#"
            import { readFileSync } from "node:fs";
            import assert from "node:assert/strict";
            for (const file of ["../private", "../Test App.app/Contents/MacOS/kipivod"])
                assert.throws(() => readFileSync(file), {code: "EPERM"});
            assert.equal(19 + 23, 42);
        "#,
        )
        .unwrap();
        let mut cmd = mac_shell(&work, Some(&node)).unwrap();
        let result = Budget {
            deadline: Instant::now() + Duration::from_secs(15),
            cancelled: &AtomicBool::new(false),
        }
        .execute(&mut cmd, Some("node --test test.mjs"))
        .unwrap();
        assert!(result.status.success(), "{result:?}");
    }

    #[test]
    fn local_shell_only_updates_selected_tree() {
        if cfg!(target_os = "macos") || validate(BotEnvironment::Local).is_ok() {
            validate(BotEnvironment::Local).unwrap();
            exercise(BotEnvironment::Local);
        }
    }

    #[test]
    #[ignore = "requires local Docker and a preinstalled sandbox image"]
    fn local_docker_only_updates_selected_tree() {
        validate(BotEnvironment::Container).unwrap();
        exercise(BotEnvironment::Container);
    }

    #[test]
    fn timeouts_and_cancellation_discard_changes() {
        let root = tempfile::tempdir().unwrap();
        if validate(BotEnvironment::Local).is_err() {
            return;
        }
        for cancelled in [false, true] {
            let err = run(
                root.path(),
                "echo unsafe > output; sleep 20",
                BotEnvironment::Local,
                Some(100),
                &AtomicBool::new(cancelled),
            )
            .unwrap_err();
            assert!(err.contains(if cancelled { "cancelled" } else { "timed out" }));
            assert!(!root.path().join("output").exists());
        }
    }

    #[test]
    fn file_tools_reject_escape_links_and_git_metadata() {
        let target = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let protected = other.path().join("read-only");
        fs::write(&protected, "protected").unwrap();
        fs::hard_link(&protected, target.path().join("linked")).unwrap();
        symlink(other.path(), target.path().join("other")).unwrap();
        symlink(other.path().join("new"), target.path().join("dangling")).unwrap();
        fs::write(target.path().join("credentials.json"), "protected").unwrap();
        for path in [
            ".env",
            "credentials.json",
            "nested/PRIVATE_KEY.txt",
            "client.pem",
            "nested/.ssh/config",
            "other/nested/new",
            "linked",
            "dangling",
            "../escape",
            ".git/config",
            ".GiT",
        ] {
            let args = json!({"path":path, "content":"unsafe"}).to_string();
            assert!(execute_scoped_tool(target.path(), "write", &args, true).is_err());
            assert!(execute_scoped_tool(target.path(), "read", &args, true).is_err());
        }
        assert_eq!(fs::read(protected).unwrap(), b"protected");
        assert_eq!(fs::read_dir(other.path()).unwrap().count(), 1);
        let result =
            execute_scoped_tool(target.path(), "grep", r#"{"pattern":"protected"}"#, true).unwrap();
        assert!(!result.contains("linked"));
        assert!(!result.contains("credentials.json"));
    }
}
