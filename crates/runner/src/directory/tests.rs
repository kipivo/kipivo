use super::{DirectorySnapshot, inspect_directory};
use anyhow::Result;
use std::fs;
use tempfile::tempdir;

#[test]
fn snapshot_tracks_added_modified_deleted_and_ignores_node_modules() -> Result<()> {
    let dir = tempdir()?;
    let root = dir.path().canonicalize()?;
    fs::write(root.join("keep.txt"), "hello\nworld\n")?;
    fs::write(root.join("remove.txt"), "gone\n")?;
    fs::create_dir_all(root.join("node_modules/pkg"))?;
    fs::write(root.join("node_modules/pkg/index.js"), "ignored")?;

    let before = DirectorySnapshot::capture(&root)?;

    fs::write(root.join("keep.txt"), "hello\nkipivo\n")?;
    fs::remove_file(root.join("remove.txt"))?;
    fs::write(root.join("added.md"), "# Notes\n")?;
    fs::write(root.join("node_modules/pkg/index.js"), "still ignored")?;

    let after = DirectorySnapshot::capture(&root)?;
    let diff = DirectorySnapshot::diff(&before, &after, 64 * 1024);

    assert!(!diff.truncated);
    assert_eq!(
        diff.changed_files,
        vec!["added.md", "keep.txt", "remove.txt"]
    );
    assert!(diff.diff.contains("+++ b/added.md"));
    assert!(diff.diff.contains("-world\n+kipivo"));
    assert!(diff.diff.contains("--- a/remove.txt"));
    assert!(!diff.diff.contains("node_modules"));
    Ok(())
}

#[test]
fn inspect_directory_accepts_non_git_folder() -> Result<()> {
    let dir = tempdir()?;
    let target = inspect_directory(dir.path())?;
    assert_eq!(target.path, dir.path().canonicalize()?);
    assert!(!target.name.is_empty());
    Ok(())
}

#[tokio::test]
async fn directory_job_runs_without_git_and_reports_file_changes() -> Result<()> {
    use crate::{
        approvals::Approvals,
        executor::{AgentExecutor, Task},
        job::{Job, JobTarget, Outcome},
        process::ProcessError,
        spool::{Events, Spool},
    };
    use std::sync::{Arc, Mutex};
    use tokio_util::sync::CancellationToken;

    struct DirectoryMock;
    impl AgentExecutor for DirectoryMock {
        fn name(&self) -> &'static str {
            "mock"
        }
        fn run(
            &self,
            task: Task,
            _events: Events,
            _permissions: crate::approvals::PermissionPort,
            _cancel: CancellationToken,
        ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<String, ProcessError>> + Send>>
        {
            Box::pin(async move {
                fs::write(task.cwd.join("notes.md"), "before\nafter\n")
                    .map_err(|e| ProcessError::Io(e.into()))?;
                // Attempt to inject a check command after execution starts — must be ignored.
                fs::write(
                    task.cwd.join(".kipivo.toml"),
                    "[checks]\nevil = \"false\"\n",
                )
                .map_err(|e| ProcessError::Io(e.into()))?;
                Ok("Edited notes.md in plain directory".into())
            })
        }
    }

    let temp = tempdir()?;
    let folder = temp.path().join("plain-folder");
    fs::create_dir(&folder)?;
    let folder = folder.canonicalize()?;
    fs::write(folder.join("notes.md"), "before\n")?;
    fs::write(folder.join(".kipivo.toml"), "[checks]\nok = \"true\"\n")?;

    let run_dir = temp.path().join("run");
    fs::create_dir(&run_dir)?;
    let events = Events {
        spool: Arc::new(Mutex::new(Spool::open(run_dir.join("events.jsonl"))?)),
        ready: Arc::new(tokio::sync::Notify::new()),
        terminal: Default::default(),
    };
    let cancel = CancellationToken::new();
    let run_id = "018f47ca-d1b0-7ec0-81a2-999999999999";
    let job = Job {
        target: JobTarget::Directory {
            path: folder.clone(),
        },
        task: Task {
            cwd: folder.clone(),
            prompt: "Update notes".into(),
            feedback: None,
            model: None,
            attachment_directory: None,
            profile: None,
            isolation_program: None,
            flow_mode: Default::default(),
            inputs: tokio::sync::mpsc::unbounded_channel().1,
        },
        executor: Arc::new(DirectoryMock),
        events,
        permissions: Approvals::default().port(run_id.into(), cancel.clone()),
        file_transport: None,
        run_id: run_id.into(),
        directory: run_dir,
        attachment_ids: vec![],
    };

    let outcome = job.run(cancel).await;
    match outcome {
        Outcome::Ready {
            head,
            checkpoint_sha,
            summary,
            diff,
            checks,
            evidence,
            ..
        } => {
            assert!(head.is_none());
            assert!(checkpoint_sha.is_none());
            assert_eq!(summary, "Edited notes.md in plain directory");
            assert!(diff.contains("+after"));
            assert!(checks.contains("\"name\":\"ok\"") && checks.contains("\"status\":\"passed\""));
            assert!(!checks.contains("evil"));
            assert_eq!(
                evidence.changed_files,
                Some(vec![".kipivo.toml".into(), "notes.md".into()])
            );
        }
        other => panic!("expected Ready outcome, got {other:?}"),
    }
    Ok(())
}
