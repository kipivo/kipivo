//! End-to-end stdio checks, including restoration after the runner restarts.
#![cfg(unix)]

use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdout, Command, Stdio};

struct Runner {
    child: Child,
    output: BufReader<ChildStdout>,
}

impl Runner {
    fn start(state: &Path) -> Self {
        Self::configured(state, |_| {})
    }

    fn configured(state: &Path, configure: impl FnOnce(&mut Command)) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_kipivod"));
        command.env_remove("KIPIVO_BOT_REMOTE_HOST");
        configure(&mut command);
        let mut child = command
            .arg("--state-dir")
            .arg(state)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        let mut runner = Self { child, output };
        let hello = runner.next();
        assert!(
            hello["capabilities"]
                .as_array()
                .unwrap()
                .contains(&json!("bot_sandbox"))
        );
        runner
    }

    fn send(&mut self, msg: Value) {
        writeln!(self.child.stdin.as_mut().unwrap(), "{msg}").unwrap();
    }

    fn next(&mut self) -> Value {
        let mut line = String::new();
        self.output.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }
}

impl Drop for Runner {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        let _ = self.child.wait();
    }
}

fn tool(cmd: &str) -> Value {
    json!({"type":"tool.exec", "executionId":"exec_test", "callId":"call_test", "toolName":"bash",
        "argumentsJson":json!({"cmd":cmd}).to_string(), "timeoutMs":3000})
}

#[test]
fn unavailable_remote_never_falls_back() {
    let state = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let mut runner = Runner::start(state.path());
    runner.send(json!({"type":"execution.start","executionId":"exec_test","workspaceId":"ws_test",
        "runId":"run_test","projectKind":"directory","rootPath":target.path().canonicalize().unwrap(),
        "executorMode":"api","environment":"remote"}));
    assert_eq!(runner.next()["outcome"], "failed");
    runner.send(tool("touch unauthorized"));
    assert_eq!(runner.next()["ok"], false);
    assert!(!target.path().join("unauthorized").exists());
}

#[cfg(target_os = "macos")]
#[test]
fn bot_worktree_scope_survives_reconciliation_and_stops_on_cancel() {
    let state = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let root = target.path().canonicalize().unwrap();
    let git = |args: &[&str]| {
        let result = Command::new("git")
            .current_dir(&root)
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.org"])
            .args(args)
            .output()
            .unwrap();
        assert!(result.status.success());
        String::from_utf8(result.stdout).unwrap().trim().to_owned()
    };
    git(&["init"]);
    git(&["commit", "--allow-empty", "-m", "fixture"]);
    let mut runner = Runner::start(state.path());
    runner.send(json!({"type":"execution.start","executionId":"exec_test","workspaceId":"ws_test",
        "runId":"run_test","projectKind":"git","rootPath":root, "executorMode":"api","environment":"local"}));
    let accepted = runner.next();
    assert_eq!(accepted["type"], "execution.accepted");
    let worktree = Path::new(accepted["worktreePath"].as_str().unwrap());
    runner.send(tool("printf reviewed > feature"));
    assert_eq!(runner.next()["ok"], true);
    assert_eq!(
        std::fs::read(worktree.join("feature")).unwrap(),
        b"reviewed"
    );
    assert!(!root.join("feature").exists());
    drop(runner);

    let mut runner = Runner::start(state.path());
    runner.send(
        json!({"type":"execution.reconcile","executionIds":["exec_test"],
        "workspaces":[{"executionId":"exec_test","rootPath":root,"worktreePath":worktree,
        "baseSha":accepted["baseSha"],"resume":true,"environment":"local"}]}),
    );
    assert_eq!(runner.next()["entries"][0]["state"], "running");
    runner.send(tool("test ! -e .git && printf restored > feature"));
    assert_eq!(runner.next()["ok"], true);
    assert_eq!(
        std::fs::read(worktree.join("feature")).unwrap(),
        b"restored"
    );
    runner.send(tool("printf cancelled > feature; sleep 10"));
    runner.send(json!({"type":"execution.cancel","executionId":"exec_test"}));
    let results = [runner.next(), runner.next()];
    assert!(results.iter().any(|v| v["outcome"] == "cancelled"));
    assert!(results.iter().any(|v| v["ok"] == false));
    runner.send(tool("printf stale > feature"));
    assert_eq!(runner.next()["ok"], false);
    assert_eq!(
        std::fs::read(worktree.join("feature")).unwrap(),
        b"restored"
    );
}

/// Exercise the actual Docker SSH transport selection, copy-in/out and cleanup
/// against a local Unix socket. This does not test SSH authentication or a VPS.
#[test]
#[ignore = "requires local Docker and a preinstalled sandbox image"]
fn remote_docker_over_loopback() {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};

    let state = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let bin = tempfile::tempdir().unwrap();
    let docker = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|dir| dir.join("docker"))
        .find(|file| file.is_absolute() && file.is_file())
        .unwrap();
    let inspect = Command::new(&docker)
        .args([
            "context",
            "inspect",
            "--format",
            "{{.Endpoints.docker.Host}}",
        ])
        .output()
        .unwrap();
    assert!(inspect.status.success());
    let endpoint = String::from_utf8(inspect.stdout).unwrap();
    assert!(endpoint.starts_with("unix:///"));

    // The child sees exactly two programs on PATH. It cannot fall back to real SSH.
    symlink(&docker, bin.path().join("docker")).unwrap();
    let ssh = bin.path().join("ssh");
    fs::write(
        &ssh,
        r#"#!/bin/sh
set -eu
case "$*" in
    *"kipivo.invalid docker system dial-stdio") ;;
    *) exit 64 ;;
esac
echo loopback >> "$TEST_LOG"
exec docker --host="$TEST_SOCKET" system dial-stdio
"#,
    )
    .unwrap();
    fs::set_permissions(&ssh, fs::Permissions::from_mode(0o700)).unwrap();
    let log = bin.path().join("loopback.log");
    let mut runner = Runner::configured(state.path(), |cmd| {
        cmd.env("PATH", bin.path())
            .env("TEST_SOCKET", endpoint.trim())
            .env("TEST_LOG", &log)
            .env("KIPIVO_BOT_REMOTE_HOST", "ssh://kipivo.invalid");
    });
    let root = target.path().canonicalize().unwrap();
    fs::write(root.join("input"), "loopback").unwrap();
    fs::write(root.join(".env"), "must not be copied").unwrap();
    runner.send(
        json!({"type":"execution.start","executionId":"exec_test","workspaceId":"ws_test",
        "runId":"run_test","projectKind":"directory","rootPath":root,
        "executorMode":"api","environment":"remote"}),
    );
    let accepted = runner.next();
    assert_eq!(accepted["type"], "execution.accepted", "{accepted}");
    let mut command = tool("test \"$PWD\" = /work && test ! -e .env && cat input > output");
    command["timeoutMs"] = json!(20_000);
    runner.send(command);
    let result = runner.next();
    assert_eq!(result["ok"], true, "{result}");
    assert_eq!(
        serde_json::from_str::<Value>(result["outputJson"].as_str().unwrap()).unwrap()["exitCode"],
        0,
        "{result}"
    );
    assert_eq!(fs::read(root.join("output")).unwrap(), b"loopback");
    assert!(fs::read_to_string(log).unwrap().lines().count() >= 6);

    // Simulated disconnect between commands must not redirect work to the host.
    fs::write(&ssh, "#!/bin/sh\nexit 1\n").unwrap();
    runner.send(tool("echo unsafe > unexpected"));
    assert_eq!(runner.next()["ok"], false);
    assert!(!root.join("unexpected").exists());
}

#[test]
fn hosting_limit_can_only_reduce_runner_concurrency() {
    let state = tempfile::tempdir().unwrap();
    for (limit, expected) in [("2", 2), ("50", 4), ("invalid", 1)] {
        let output = Command::new(env!("CARGO_BIN_EXE_kipivod"))
            .env("KIPIVO_RUNNER_CONCURRENCY_LIMIT", limit)
            .arg("--state-dir")
            .arg(state.path())
            .args(["--max-concurrency", "4"])
            .output()
            .unwrap();
        let hello: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(hello["maxConcurrency"], expected);
    }
}
