use anyhow::{Context, Result, ensure};
use kipivo_runner::{Binding, Credentials, Home};
use serde_json::Value;
use std::{
    fs::{self, Permissions},
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    os::unix::fs::{DirBuilderExt, PermissionsExt, symlink},
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

static NEXT_FIXTURE: AtomicU64 = AtomicU64::new(0);

const RUNNER_ID: &str = "018f47ca-d1b0-7ec0-81a2-111111111111";
const PROJECT: &str = "018f47ca-d1b0-7ec0-81a2-222222222222";
const MISMATCH: &str = "018f47ca-d1b0-7ec0-81a2-333333333333";
const NOT_GIT: &str = "018f47ca-d1b0-7ec0-81a2-444444444444";
const MISSING: &str = "018f47ca-d1b0-7ec0-81a2-555555555555";
const TEST_TOKEN: &str = "fixture-unprefixed-enrollment-value";
const REMOTE: &str = "https://person:fixture-remote-password@example.test/repo.git";
const OTHER_REMOTE: &str = "https://example.test/different.git";

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Result<Self> {
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let sequence = NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed);
        let directory = std::env::temp_dir().join(format!(
            "kipivo-diagnostics-test-{}-{nonce}-{sequence}",
            std::process::id()
        ));
        fs::DirBuilder::new().mode(0o700).create(&directory)?;
        Ok(Self(directory))
    }

    fn home_path(&self) -> PathBuf {
        self.0.join("home")
    }

    fn home(&self) -> Result<Home> {
        Home::new(self.home_path())
    }

    fn cli(&self) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_kipivo"));
        command.env("KIPIVO_HOME", self.home_path());
        command
    }

    fn logs(&self) -> Result<PathBuf> {
        let logs = self.home_path().join("logs");
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&logs)?;
        Ok(logs)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn output(command: &mut Command) -> Result<String> {
    let Output {
        status,
        stdout,
        stderr,
    } = command.output()?;
    ensure!(status.success(), "diagnostic exited with {status}");
    let text = String::from_utf8(stdout)?;
    let errors = String::from_utf8(stderr)?;
    for marker in [
        TEST_TOKEN,
        "fixture-remote-password",
        "fixture-http-body",
        "fixture-version-value",
    ] {
        assert!(!text.contains(marker) && !errors.contains(marker));
    }
    Ok(text)
}

fn git_program() -> Result<PathBuf> {
    std::env::var_os("PATH")
        .into_iter()
        .flat_map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .map(|path| path.join("git"))
        .find(|path| path.is_file())
        .context("Git not found for the repository fixture")
}

fn bind(home: &Home, id: &str, path: PathBuf, repo_url: &str) -> Result<()> {
    home.bind(
        id.into(),
        Binding {
            kind: kipivo_runner::ProjectKind::Git,
            local_path: path,
            repo_url: repo_url.into(),
            default_branch: "main".into(),
        },
    )
}

fn scripts(fixture: &Fixture, git: &Path) -> Result<PathBuf> {
    let bin = fixture.0.join("bin");
    fs::create_dir(&bin)?;
    symlink(git, bin.join("git"))?;
    let acp = bin.join("codex-acp");
    fs::write(
        &acp,
        r#"#!/bin/sh
IFS= read -r request
printf '%s\n' '{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":1,"agentInfo":{"version":"1.2.3","title":"fixture-version-value"}}}'
"#,
    )?;
    let cli = bin.join("codex");
    fs::write(
        &cli,
        r#"#!/bin/sh
case "$1" in
    exec) printf '%s\n' '--sandbox --ephemeral --json --ignore-user-config' ;;
    --version) printf '%s\n' 'fake-cli 2.4.0 fixture-version-value' ;;
    *) exit 1 ;;
esac
"#,
    )?;
    for script in [acp, cli] {
        fs::set_permissions(script, Permissions::from_mode(0o700))?;
    }
    Ok(bin)
}

fn request(mut stream: TcpStream) -> Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    let mut bytes = Vec::new();
    let mut buffer = [0; 512];
    while !bytes.ends_with(b"\r\n\r\n") {
        let read = stream.read(&mut buffer)?;
        ensure!(
            read != 0 && bytes.len() <= 8192,
            "health check request ended early"
        );
        bytes.extend_from_slice(&buffer[..read]);
    }
    let request = String::from_utf8(bytes)?.to_ascii_lowercase();
    assert!(request.starts_with("get /healthz http/"));
    assert!(!request.contains("authorization:"));
    let body = "fixture-http-body";
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )?;
    Ok(())
}

fn assert_check<'a>(report: &'a Value, name: &str, status: &str) -> &'a Value {
    let check = report["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["name"] == name)
        .unwrap();
    assert_eq!(check["status"], status);
    check
}

#[test]
fn doctor_json_checks_enrollment_health_bindings_and_mock_executors() -> Result<()> {
    let fixture = Fixture::new()?;
    let home = fixture.home()?;
    let git = git_program()?;
    let bin = scripts(&fixture, &git)?;
    let listener = TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let api_url = format!("http://{}", listener.local_addr()?);
    let credentials = Credentials {
        api_url: api_url.clone(),
        runner_token: TEST_TOKEN.into(),
    };
    home.save_registered_credentials(&credentials, RUNNER_ID)?;
    let repo = fixture.0.join("project");
    assert!(
        Command::new(git)
            .args(["init", "-q", "-b", "main"])
            .arg(&repo)
            .status()?
            .success()
    );
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args(["remote", "add", "origin", REMOTE])
            .status()?
            .success()
    );
    bind(&home, PROJECT, repo.clone(), REMOTE)?;
    bind(&home, MISMATCH, repo, OTHER_REMOTE)?;
    bind(&home, NOT_GIT, fixture.0.clone(), REMOTE)?;
    bind(&home, MISSING, fixture.0.join("absent"), REMOTE)?;

    let server = thread::spawn(move || -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match listener.accept() {
                Ok((stream, _)) => return request(stream),
                Err(error)
                    if error.kind() == std::io::ErrorKind::WouldBlock
                        && Instant::now() < deadline =>
                {
                    thread::sleep(Duration::from_millis(10))
                }
                Err(error) => return Err(error.into()),
            }
        }
    });
    let report: Value = serde_json::from_str(&output(
        fixture.cli().args(["doctor", "--json"]).env("PATH", &bin),
    )?)?;
    server.join().expect("health fixture thread")?;
    assert_eq!(report["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(report["os"], std::env::consts::OS);
    assert_eq!(report["arch"], std::env::consts::ARCH);
    assert_eq!(
        assert_check(&report, "credentials", "PASS")["details"]["mode"],
        "0600"
    );
    assert_eq!(
        assert_check(&report, "credentials", "PASS")["details"]["api_url"],
        format!("{api_url}/")
    );
    assert_eq!(
        assert_check(&report, "credentials", "PASS")["details"]["runner_id"],
        "…11111111"
    );
    assert!(!report.to_string().contains(RUNNER_ID));
    assert_check(&report, "daemon", "WARN");
    assert_check(&report, "git", "PASS");
    let health = assert_check(&report, "control_plane", "PASS");
    assert_eq!(health["details"]["http_status"], 200);
    assert!(health["details"]["latency_ms"].is_number());

    let checks = report["checks"].as_array().unwrap();
    for (id, status, reason) in [
        (PROJECT, "PASS", "matches the binding"),
        (MISMATCH, "FAIL", "differs from the binding"),
        (NOT_GIT, "FAIL", "is not a Git repository root"),
        (MISSING, "FAIL", "Local directory is unavailable"),
    ] {
        let check = checks
            .iter()
            .find(|check| check["details"]["project_id"] == id)
            .unwrap();
        assert_eq!(check["status"], status);
        assert!(check["summary"].as_str().unwrap().contains(reason));
    }
    let executors: Vec<_> = checks
        .iter()
        .filter(|item| item["name"] == "executor")
        .collect();
    assert_eq!(executors.len(), 3);
    assert!(
        executors
            .iter()
            .any(|item| item["details"]["kind"] == "ACP" && item["details"]["version"] == "1.2.3")
    );
    assert!(
        executors
            .iter()
            .any(|item| item["details"]["kind"] == "CLI" && item["details"]["version"] == "2.4.0")
    );
    assert!(executors.iter().any(|item| item["status"] == "WARN"));

    // The listener has exited. Connection errors and invalid file permissions stay reportable.
    let disconnected: Value = serde_json::from_str(&output(
        fixture.cli().args(["doctor", "--json"]).env("PATH", &bin),
    )?)?;
    assert_check(&disconnected, "control_plane", "FAIL");
    let path = fixture.home_path().join("credentials");
    fs::set_permissions(path, Permissions::from_mode(0o644))?;
    let insecure: Value = serde_json::from_str(&output(
        fixture.cli().args(["doctor", "--json"]).env("PATH", &bin),
    )?)?;
    assert_eq!(
        assert_check(&insecure, "credentials", "FAIL")["details"]["mode"],
        "0644"
    );
    assert_check(&insecure, "control_plane", "WARN");
    Ok(())
}

fn log_file(path: &Path, text: &str) -> Result<()> {
    fs::write(path, text)?;
    fs::set_permissions(path, Permissions::from_mode(0o600))?;
    Ok(())
}

#[test]
fn logs_prints_the_last_ten_lines_and_handles_an_absent_log() -> Result<()> {
    let fixture = Fixture::new()?;
    let missing = output(fixture.cli().args(["logs", "--lines", "10"]))?;
    assert!(missing.contains("kipivo daemon"));
    fixture.home()?.save_credentials(&Credentials {
        api_url: "http://127.0.0.1:3000".into(),
        runner_token: TEST_TOKEN.into(),
    })?;
    let path = fixture.logs()?.join("daemon.log");
    let mut records: Vec<_> = (1..=18).map(|number| format!("line {number}")).collect();
    records.push(TEST_TOKEN.into());
    records.push("Bearer fixture-bearer-value".into());
    log_file(&path, &records.join("\n"))?;
    let text = output(fixture.cli().args(["logs", "--lines", "10"]))?;
    assert_eq!(
        text.lines().collect::<Vec<_>>(),
        [
            "line 11",
            "line 12",
            "line 13",
            "line 14",
            "line 15",
            "line 16",
            "line 17",
            "line 18",
            "[redacted]",
            "[redacted]",
        ]
    );
    assert!(!text.contains("fixture-bearer-value"));
    Ok(())
}

struct Follow(Child);

impl Drop for Follow {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn logs_follows_rotation_and_truncation_then_exits_on_interrupt() -> Result<()> {
    let fixture = Fixture::new()?;
    let directory = fixture.logs()?;
    let log = directory.join("daemon.log");
    log_file(&log, "first\n")?;
    let mut child = Follow(
        fixture
            .cli()
            .args(["logs", "--lines", "1", "--follow"])
            .stdout(Stdio::piped())
            .spawn()?,
    );
    let (send, recv) = mpsc::channel();
    let reader = BufReader::new(child.0.stdout.take().unwrap());
    let reader = thread::spawn(move || {
        for value in reader.lines().map_while(std::result::Result::ok) {
            if send.send(value).is_err() {
                break;
            }
        }
    });
    let next_line = || recv.recv_timeout(Duration::from_secs(5));
    assert_eq!(next_line()?, "first");
    fs::OpenOptions::new()
        .append(true)
        .open(&log)?
        .write_all(b"second\n")?;
    fs::rename(&log, directory.join("daemon.log.2"))?;
    log_file(&directory.join("daemon.log.1"), "intervening\n")?;
    log_file(&log, "after rotation\n")?;
    assert_eq!(next_line()?, "second");
    assert_eq!(next_line()?, "intervening");
    assert_eq!(next_line()?, "after rotation");
    log_file(&log, "replaced in place after truncation\n")?;
    assert_eq!(next_line()?, "replaced in place after truncation");
    assert!(
        Command::new("/bin/kill")
            .args(["-s", "INT", &child.0.id().to_string()])
            .status()?
            .success()
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(status) = child.0.try_wait()? {
            assert!(status.success());
            break;
        }
        ensure!(Instant::now() < deadline, "logs did not exit on interrupt");
        thread::sleep(Duration::from_millis(10));
    }
    reader.join().expect("log fixture reader");
    Ok(())
}
