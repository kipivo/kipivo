use super::*;
use std::{fs, os::unix::fs::symlink};

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
const TRUSTED: &str = r#"
[checks]
audit = "false"

[preview]
glob = "proof/*.png"
timeout_secs = 10
before_cmd = '''
mkdir -p proof
printf '\211PNG\r\n\032\n%s' "$(cat file.txt)" > proof/dashboard.png
cp proof/dashboard.png proof/account.png
'''
after_cmd = '''
mkdir -p proof
printf '\211PNG\r\n\032\n%s' "$(cat file.txt)" > proof/dashboard.png
cp proof/dashboard.png proof/account.png
'''
"#;

#[test]
fn glob_scan_accepts_only_bounded_regular_images_under_the_worktree() -> Result<()> {
    let root = tempfile::tempdir()?;
    let outside = tempfile::tempdir()?;
    let worktree = root.path().canonicalize()?;
    fs::create_dir_all(worktree.join("proof/inner"))?;
    fs::write(worktree.join("proof/inner/real.png"), PNG)?;
    fs::write(outside.path().join("direct.png"), PNG)?;
    symlink(outside.path(), worktree.join("proof/nested"))?;
    symlink(
        outside.path().join("direct.png"),
        worktree.join("proof/link.png"),
    )?;
    fs::write(
        worktree.join("proof/script.png"),
        "<script>alert(1)</script>",
    )?;
    fs::write(worktree.join("proof/huge.png"), PNG)?;
    File::options()
        .write(true)
        .open(worktree.join("proof/huge.png"))?
        .set_len(MAX_IMAGE_BYTES + 1)?;
    let cancel = CancellationToken::new();
    let result = ImagePattern::new("proof/**/*.png")?.collect(&worktree, &cancel)?;
    assert_eq!(result.keys().collect::<Vec<_>>(), ["proof/inner/real.png"]);
    assert!(ImagePattern::new("../*.png").is_err());
    assert!(ImagePattern::new("/private/*.png").is_err());
    assert!(ImagePattern::new("**/.git/*").is_err());
    Ok(())
}

#[tokio::test]
async fn preview_timeout_kills_its_background_processes() -> Result<()> {
    let root = tempfile::tempdir()?;
    let worktree = root.path().canonicalize()?;
    let res = capture_images(
        &worktree,
        Some("(while [ ! -f release ]; do sleep 0.02; done; touch escaped) & touch started; wait"),
        ImagePattern::new("*.png")?,
        Duration::from_secs(1),
        &CancellationToken::new(),
    )
    .await;
    // Let any buggy surviving child exit instead of relying on competing sleeps.
    fs::write(worktree.join("release"), "")?;
    assert!(res.is_err());
    assert!(worktree.join("started").exists());
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert!(!worktree.join("escaped").exists());
    Ok(())
}

#[derive(Clone)]
struct MutatingMock;

impl crate::executor::AgentExecutor for MutatingMock {
    fn name(&self) -> &'static str {
        "preview-test"
    }

    fn run(
        &self,
        task: crate::executor::Task,
        events: crate::spool::Events,
        _permissions: crate::approvals::PermissionPort,
        _cancel: CancellationToken,
    ) -> crate::executor::Execution {
        Box::pin(async move {
            fs::write(task.cwd.join("file.txt"), "edited")
                .map_err(|error| process::ProcessError::Io(error.into()))?;
            fs::write(
                task.cwd.join(".kipivo.toml"),
                "[preview]\nglob='fake.png'\nbefore_cmd='touch forbidden'\nafter_cmd='touch forbidden'\n",
            ).map_err(|error| process::ProcessError::Io(error.into()))?;
            events
                .terminal
                .record("\u{1b}[32mReady\u{1b}[0m\nAuthorization: proprietary-fixture-value");
            Ok("Updated".into())
        })
    }
}

async fn git_command(path: &Path, args: &[&str]) -> Result<String> {
    let mut command = process::command("git", path);
    command
        .args([
            "-c",
            "commit.gpgSign=false",
            "-c",
            "core.hooksPath=/dev/null",
        ])
        .args(args);
    let output = process::complete(
        process::run(
            command,
            None,
            4096,
            Duration::from_secs(5),
            &CancellationToken::new(),
        )
        .await,
    )?;
    Ok(output.stdout.trim().to_owned())
}

const RUN_ID: &str = "018f47ca-d1b0-7ec0-81a2-111111111111";

#[tokio::test]
async fn run_uses_base_config_and_uploads_a_multi_image_manifest() -> Result<()> {
    use crate::{
        Binding, Home,
        approvals::Approvals,
        executor::Task,
        git::Checkout,
        job::Job,
        spool::{Events, Spool},
        wire::{ArtifactKind, Finished, RunnerMessage},
    };
    use std::sync::{Arc, Mutex};

    let root = tempfile::tempdir()?;
    let home = Home::new(root.path().join("home"))?;
    let repo = root.path().join("repo");
    fs::create_dir(&repo)?;
    git_command(&repo, &["init", "-b", "main"]).await?;
    git_command(&repo, &["config", "user.name", "Preview fixture"]).await?;
    git_command(&repo, &["config", "user.email", "preview@example.test"]).await?;
    git_command(
        &repo,
        &["remote", "add", "origin", "https://example.test/preview"],
    )
    .await?;
    fs::write(repo.join("file.txt"), "baseline")?;
    fs::write(repo.join(".kipivo.toml"), TRUSTED)?;
    git_command(&repo, &["add", "."]).await?;
    git_command(&repo, &["commit", "-m", "Base"]).await?;
    let binding = Binding {
        kind: crate::state::ProjectKind::Git,
        local_path: repo.clone(),
        repo_url: "https://example.test/preview".into(),
        default_branch: "main".into(),
    };
    let checkout = Checkout::resolve(
        &home,
        &binding,
        "018f47ca-d1b0-7ec0-81a2-222222222222",
        RUN_ID,
    )
    .await?;
    let base_sha = checkout.default_head().await?;
    let task = Task {
        cwd: checkout.worktree.clone(),
        prompt: "Update".into(),
        feedback: None,
        model: None,
        attachment_directory: None,
        profile: None,
        isolation_program: None,
        flow_mode: Default::default(),
        inputs: tokio::sync::mpsc::unbounded_channel().1,
    };
    let directory = root.path().join("run");
    fs::create_dir(&directory)?;
    let events = Events {
        spool: Arc::new(Mutex::new(Spool::open(directory.join("events.jsonl"))?)),
        ready: Arc::new(tokio::sync::Notify::new()),
        terminal: Default::default(),
    };
    let cancel = CancellationToken::new();
    let (client, server) = image_upload_server().await?;
    let run_worktree = checkout.worktree.clone();
    let job = Job {
        target: crate::job::JobTarget::Git {
            checkout,
            base_sha,
            parent: None,
        },
        task,
        executor: Arc::new(MutatingMock),
        events,
        permissions: Approvals::default().port(RUN_ID.into(), cancel.clone()),
        file_transport: Some(client),
        run_id: RUN_ID.into(),
        directory,
        attachment_ids: vec![],
    };
    let outcome = job.run(cancel).await;
    let messages = outcome.messages(RUN_ID);
    assert!(!run_worktree.join("forbidden").exists());
    assert!(!repo.join("proof").exists());
    assert!(
        !git_command(&repo, &["worktree", "list", "--porcelain"])
            .await?
            .contains("preview-")
    );

    let [
        ..,
        RunnerMessage::Finished(Finished::Ok {
            timings: Some(timings),
            ..
        }),
    ] = &messages[..]
    else {
        panic!("missing successful result: {outcome:?}")
    };
    assert!(timings.worktree_ms.is_some() && timings.executor_ms.is_some());
    let check_timings = timings.checks.as_ref().context("missing check timings")?;
    assert_eq!(check_timings.len(), 1);
    assert_eq!(check_timings[0].name, "audit");
    assert!(!check_timings[0].ok);

    let raw = messages
        .iter()
        .find_map(|message| match message {
            RunnerMessage::Artifact {
                kind: ArtifactKind::RawLog,
                content,
                file_id: None,
                ..
            } => Some(content),
            _ => None,
        })
        .context("missing raw log")?;
    assert_eq!(raw, "\u{1b}[32mReady\u{1b}[0m\n[redacted]");
    let manifest = messages
        .iter()
        .find_map(|message| match message {
            RunnerMessage::Artifact {
                kind: ArtifactKind::VisualPreview,
                content,
                file_id: None,
                ..
            } => Some(content),
            _ => None,
        })
        .context("missing visual manifest")?;
    let manifest: serde_json::Value = serde_json::from_str(manifest)?;
    let items = manifest["items"]
        .as_array()
        .context("missing preview items")?;
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["label"], "proof/account.png");
    assert_eq!(items[1]["label"], "proof/dashboard.png");
    let uploaded = tokio::time::timeout(Duration::from_secs(2), server).await???;
    for (item, pair) in items.iter().zip(uploaded.chunks_exact(2)) {
        assert_eq!(item["beforeFileId"], pair[0].0);
        assert_eq!(item["afterFileId"], pair[1].0);
        assert_eq!(pair[0].1, "baseline");
        assert_eq!(pair[1].1, "edited");
    }
    Ok(())
}

async fn image_upload_server() -> Result<(
    AttachmentClient,
    tokio::task::JoinHandle<Result<Vec<(String, String)>>>,
)> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = reqwest::Url::parse(&format!("http://{}", listener.local_addr()?))?;
    let client = AttachmentClient::new(url, "Bearer proprietary-fixture-value".parse()?)?;
    let server =
        tokio::spawn(async move {
            let mut uploaded = Vec::new();
            for _ in 0..4 {
                let (socket, _) = listener.accept().await?;
                let mut socket = BufReader::new(socket);
                let mut line = String::new();
                socket.read_line(&mut line).await?;
                assert_eq!(
                    line,
                    format!("POST /api/runner/runs/{RUN_ID}/preview-assets HTTP/1.1\r\n")
                );
                let mut size = None;
                let mut mime = false;
                loop {
                    line.clear();
                    if socket.read_line(&mut line).await? == 0 || line == "\r\n" {
                        break;
                    }
                    let header = line.to_ascii_lowercase();
                    if let Some(value) = header.strip_prefix("content-length:") {
                        size = Some(value.trim().parse::<usize>()?);
                    }
                    mime |= header.trim() == "content-type: image/png";
                }
                assert!(mime);
                let mut contents = vec![0; size.context("missing request length")?];
                socket.read_exact(&mut contents).await?;
                let data = contents.strip_prefix(PNG).context("missing PNG header")?;
                let id = uuid::Uuid::now_v7().to_string();
                let response = serde_json::json!({"id": id}).to_string();
                socket.get_mut().write_all(format!(
                "HTTP/1.1 201 Created\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                response.len(), response,
            ).as_bytes()).await?;
                uploaded.push((id, std::str::from_utf8(data)?.into()));
            }
            Ok(uploaded)
        });
    Ok((client, server))
}
