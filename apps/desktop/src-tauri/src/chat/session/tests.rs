use super::*;
use std::{
    pin::{Pin, pin},
    task::{Context, Poll, Waker},
};

fn poll_once<F: Future>(future: Pin<&mut F>) -> Poll<F::Output> {
    future.poll(&mut Context::from_waker(Waker::noop()))
}

fn codex() -> Launch {
    Launch::Codex {
        model: None,
        prompt: "test".into(),
        resume: None,
        access: ChatAccess::ReadOnly,
    }
}

impl Session {
    pub(in crate::chat) fn start_test_turn(
        &self,
        id: u32,
    ) -> (watch::Receiver<bool>, watch::Sender<bool>) {
        let (cancel, rx) = watch::channel(false);
        let (stopped, _) = watch::channel(false);
        self.lock().unwrap().active = Some(Active {
            id,
            may_write: false,
            cancel,
            stopped: stopped.clone(),
            input: None,
        });
        (rx, stopped)
    }
}

#[tokio::test]
async fn only_a_label_is_exposed_and_the_folder_cannot_change_during_a_turn() {
    let session = Session::default();
    let select = session.begin_selection().unwrap();
    let root = std::path::MAIN_SEPARATOR_STR;
    assert_eq!(
        session.select_folder(select, root.into()).await,
        Ok(Some(root.into()))
    );
    let select = session.begin_selection().unwrap();
    assert_eq!(
        session
            .select_folder(select, "private/example".into())
            .await,
        Ok(Some("example".into()))
    );
    let (lease, folder, ..) = session.reserve(1, codex()).unwrap();
    assert_eq!(folder, Some("private/example".into()));
    assert_eq!(session.selected_folder().unwrap(), folder);
    assert_eq!(session.reset(true), Err(ChatError::ChatBusy));
    assert!(matches!(
        session.begin_selection(),
        Err(ChatError::ChatBusy)
    ));
    assert!(matches!(
        session.reserve(2, Launch::External {}),
        Err(ChatError::ChatBusy)
    ));
    assert!(session.write(1, "{}".into()).is_err());
    drop(lease);
    assert_eq!(session.reset(false), Ok(Some("example".into())));
    assert_eq!(session.reset(true), Ok(None));
}

#[tokio::test]
async fn folder_handles_expire_on_reload_and_a_review_cannot_cross_a_reset() {
    let session = Session::default();
    let root = tempfile::tempdir().unwrap();
    let path = root.path().canonicalize().unwrap();
    let key = project_key(&path);
    session
        .select_folder(session.begin_selection().unwrap(), path.clone())
        .await
        .unwrap();
    let review = session.begin_selection().unwrap();
    let (_, revision) = session.project(&key).unwrap();
    session.reset(false).unwrap();
    assert_ne!(session.project(&key).unwrap().1, revision);
    assert_eq!(
        session.finish_review(review, || panic!()),
        Err(ChatError::AccessRequired)
    );
    session.reset(true).unwrap();
    assert!(session.project(&key).is_err());
    assert_eq!(session.recalled(&key).unwrap(), path);
    session.page_started();
    assert!(session.recalled(&key).is_err());
}

#[tokio::test]
async fn account_switch_revokes_picks_permissions_and_live_connections() {
    let session = Session::default();
    let path = PathBuf::from("example");
    let key = project_key(&path);
    session
        .select_folder(session.begin_selection().unwrap(), path)
        .await
        .unwrap();
    session
        .request_access(ChatAccess::FullAccess, async |_| true)
        .await
        .unwrap();
    let (lease, _, _, cancel) = session.reserve(7, Launch::External {}).unwrap();
    let pending = session.begin_selection().unwrap();
    assert_eq!(
        session.switch_workspace("../../other".into()).await,
        Err(ChatError::ChatUnavailable)
    );
    assert!(!*cancel.borrow());
    let mut switch = pin!(session.switch_workspace("a".repeat(64)));
    assert!(poll_once(switch.as_mut()).is_pending());
    assert!(*cancel.borrow());
    assert!(session.write(7, "stale".into()).is_err());
    assert_eq!(session.selected_folder(), Ok(None));
    assert!(session.recalled(&key).is_err());
    assert_eq!(session.lock().unwrap().access, ChatAccess::ReadOnly);
    drop(lease);
    assert_eq!(switch.await, Ok(()));
    assert_eq!(session.workspace().unwrap(), "a".repeat(64));
    assert!(
        session
            .select_folder(pending, "stale".into())
            .await
            .is_err()
    );
    assert!(matches!(
        session.reserve(8, with_access(ChatAccess::FullAccess)),
        Err(ChatError::AccessRequired)
    ));
    session.switch_workspace("guest".into()).await.unwrap();
    assert_eq!(session.workspace().unwrap(), "guest");
}

#[tokio::test]
async fn a_stale_channel_cannot_write_to_or_stop_a_new_connection() {
    let session = Session::default();
    let (lease, _, _job, rx) = session.reserve(2, Launch::External {}).unwrap();
    assert_eq!(session.stop(Some(1)).await, Ok(false));
    assert!(!*rx.borrow());
    assert_eq!(
        session.write(1, "stale".into()),
        Err(ChatError::ChatUnavailable)
    );
    assert!(session.write(2, "x".repeat(128 * 1024 + 1)).is_err());
    for invalid in ["", "one\ntwo", "one\rtwo", "one\0"] {
        assert!(session.write(2, invalid.into()).is_err());
    }
    for _ in 0..8 {
        session.write(2, "current".into()).unwrap();
    }
    assert!(session.write(2, "overflow".into()).is_err());
    let mut stop = pin!(session.stop(Some(2)));
    assert!(poll_once(stop.as_mut()).is_pending());
    assert!(*rx.borrow());
    drop(lease);
    assert_eq!(stop.await, Ok(true));
    assert!(session.write(2, "{}".into()).is_err());
}

#[tokio::test]
async fn an_interrupted_scratch_setup_releases_the_slot_and_close_waiters() {
    for close in [false, true] {
        let session = Session::default();
        let mut task =
            Box::pin(session.run(1, codex(), async || std::future::pending().await, |_| true));
        assert!(poll_once(task.as_mut()).is_pending());
        if close {
            let Close::AfterTurn(mut stopped) = session.request_close() else {
                panic!()
            };
            assert!(matches!(session.request_close(), Close::Waiting));
            assert_eq!(session.selected_folder(), Err(ChatError::ChatBusy));
            drop(task);
            stopped.changed().await.unwrap();
            assert!(*stopped.borrow());
            assert_eq!(session.reset(true), Err(ChatError::ChatBusy));
            session.close_failed();
        } else {
            let mut stop = pin!(session.stop(Some(1)));
            assert!(poll_once(stop.as_mut()).is_pending());
            assert_eq!(task.await, Err(TurnError::Agent(AgentError::Stopped)));
            assert_eq!(stop.await, Ok(true));
        }
        assert_eq!(session.reset(true), Ok(None));
        assert!(matches!(session.request_close(), Close::Allow));
    }
}

#[tokio::test]
async fn scratch_failure_and_panic_release_the_slot() {
    let session = Arc::new(Session::default());
    let failure = session
        .run(
            1,
            codex(),
            async || Err(ChatError::ScratchCreateFailed),
            |_| true,
        )
        .await;
    assert_eq!(
        failure,
        Err(TurnError::Chat(ChatError::ScratchCreateFailed))
    );
    let copy = session.clone();
    let task = tokio::spawn(async move {
        copy.run(2, codex(), async || panic!("test"), |_| true)
            .await
    });
    assert!(task.await.unwrap_err().is_panic());
    assert_eq!(session.reset(true), Ok(None));
}

#[tokio::test]
async fn a_picker_outlives_its_caller_and_cannot_overwrite_a_reset() {
    let session = Session::default();
    let ticket = session.begin_selection().unwrap();
    let (tx, rx) = tokio::sync::oneshot::channel();
    let callback = move || {
        let _ = tx.send(ticket);
    };
    drop(rx);
    assert!(matches!(
        session.begin_selection(),
        Err(ChatError::ChatBusy)
    ));
    callback();
    let ticket = session.begin_selection().unwrap();
    session.reset(true).unwrap();
    assert_eq!(
        session.select_folder(ticket, "delayed".into()).await,
        Err(ChatError::ChatUnavailable)
    );
    assert!(session.begin_selection().is_ok());
}

#[tokio::test]
async fn only_a_confirmed_current_selection_closes_an_idle_interactive_process() {
    let session = Session::default();
    let (lease, _, _job, rx) = session.reserve(1, Launch::External {}).unwrap();
    drop(session.begin_selection().unwrap());
    let stale = session.begin_selection().unwrap();
    session.write(1, "{}".into()).unwrap();
    assert_eq!(
        session.select_folder(stale, "old".into()).await,
        Err(ChatError::ChatUnavailable)
    );
    assert!(!*rx.borrow());
    let workspace = tempfile::tempdir().unwrap();
    let project = workspace.path().join("next");
    std::fs::create_dir(&project).unwrap();
    let project = project.canonicalize().unwrap();
    let ticket = session.begin_selection().unwrap();
    let mut change = pin!(session.select_folder(ticket, project.clone()));
    assert!(poll_once(change.as_mut()).is_pending());
    assert!(*rx.borrow());
    drop(lease);
    assert_eq!(change.await, Ok(Some("next".into())));
    let (_lease, folder, ..) = session.reserve(2, Launch::External {}).unwrap();
    assert_eq!(folder, Some(project));
    assert!(session.write(1, "stale".into()).is_err());
}

fn with_access(access: ChatAccess) -> Launch {
    Launch::Codex {
        model: None,
        prompt: "test".into(),
        resume: Some("ab-12".into()),
        access,
    }
}

#[tokio::test]
async fn access_requires_a_picked_project_and_native_confirmation() {
    let session = Session::default();
    let write = ChatAccess::WorkspaceWrite;
    let full = ChatAccess::FullAccess;
    let denied = |access| {
        matches!(
            session.reserve(1, Launch::Kipivo { access }),
            Err(ChatError::AccessRequired)
        ) && matches!(
            session.reserve(1, Launch::Pi { access }),
            Err(ChatError::AccessRequired)
        ) && matches!(
            session.reserve(1, with_access(access)),
            Err(ChatError::AccessRequired)
        )
    };
    for mode in [write, full] {
        assert!(denied(mode));
        assert_eq!(
            session
                .request_access(mode, async |_| panic!("no project"))
                .await,
            Err(ChatError::AccessRequired)
        );
    }
    let project = PathBuf::from("example");
    session
        .select_folder(session.begin_selection().unwrap(), project.clone())
        .await
        .unwrap();
    assert!(denied(write));
    assert!(denied(full));
    assert!(
        !session
            .request_access(write, async |_| false)
            .await
            .unwrap()
    );
    assert!(denied(write));
    assert!(
        session
            .request_access(write, async |path| path == project)
            .await
            .unwrap()
    );
    assert!(!session.request_access(full, async |_| false).await.unwrap());
    assert!(denied(full));
    for launch in [
        with_access(write),
        Launch::External {},
        Launch::Kipivo { access: write },
        Launch::Pi { access: write },
        with_access(write),
    ] {
        let (lease, folder, _, _) = session.reserve(1, launch).unwrap();
        assert_eq!(folder.as_ref(), Some(&project));
        assert_eq!(
            session.request_access(full, async |_| true).await,
            Err(ChatError::ChatBusy)
        );
        drop(lease);
    }
    session
        .request_access(ChatAccess::ReadOnly, async |_| {
            panic!("no confirmation for read-only")
        })
        .await
        .unwrap();
    assert!(denied(write));
    assert!(session.request_access(full, async |_| true).await.unwrap());
    assert!(denied(write));
    for launch in [
        Launch::Kipivo { access: full },
        Launch::Pi { access: full },
        with_access(full),
    ] {
        let (lease, folder, _, _) = session.reserve(3, launch).unwrap();
        assert_eq!(folder.as_ref(), Some(&project));
        drop(lease);
    }
    session
        .request_access(ChatAccess::ReadOnly, async |_| unreachable!())
        .await
        .unwrap();
    assert!(denied(full));
    assert!(denied(write));
    drop(session.reserve(6, codex()).unwrap());
}

#[tokio::test]
async fn a_reload_reset_or_folder_change_revokes_writes_and_rejects_late_approvals() {
    let session = Session::default();
    let write = ChatAccess::WorkspaceWrite;
    session
        .select_folder(session.begin_selection().unwrap(), "first".into())
        .await
        .unwrap();
    let approve = || session.request_access(write, async |_| true);
    let assert_revoked = || {
        for mode in [write, ChatAccess::FullAccess] {
            for launch in [
                with_access(mode),
                Launch::Kipivo { access: mode },
                Launch::Pi { access: mode },
            ] {
                assert!(matches!(
                    session.reserve(1, launch),
                    Err(ChatError::AccessRequired)
                ));
            }
        }
    };
    approve().await.unwrap();
    session.reset(false).unwrap();
    assert_revoked();
    approve().await.unwrap();
    session
        .select_folder(session.begin_selection().unwrap(), "second".into())
        .await
        .unwrap();
    assert_revoked();
    for reload in [true, false] {
        let (permit, decision) = tokio::sync::oneshot::channel();
        let mut request =
            pin!(session.request_access(write, async move |_| decision.await.unwrap()));
        assert!(poll_once(request.as_mut()).is_pending());
        assert!(matches!(
            session.begin_selection(),
            Err(ChatError::ChatBusy)
        ));
        if reload {
            session.page_started();
        } else {
            session.reset(false).unwrap();
        }
        permit.send(true).unwrap();
        assert_eq!(request.await, Err(ChatError::AccessRequired));
        assert_revoked();
    }
    for access in [write, ChatAccess::FullAccess] {
        for launch in [
            with_access(access),
            Launch::Kipivo { access },
            Launch::Pi { access },
        ] {
            session
                .request_access(access, async |_| true)
                .await
                .unwrap();
            let (lease, _, _, cancel) = session.reserve(4, launch).unwrap();
            session.page_started();
            assert!(*cancel.borrow());
            drop(lease);
            assert_revoked();
        }
    }
}

#[tokio::test]
async fn a_review_changes_one_file_once_without_enabling_writable_launches() {
    use crate::chat::project::Proposal;
    let session = Session::default();
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let path = root.join("example.txt");
    std::fs::write(&path, "before\n").unwrap();
    let key = project_key(&root);
    session
        .select_folder(session.begin_selection().unwrap(), root.clone())
        .await
        .unwrap();
    let patch = "--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n";
    let (_, version) = session.project(&key).unwrap();
    let proposal = Proposal::prepare(&root, version, patch).unwrap();
    let selection = session.begin_selection().unwrap();
    session
        .finish_review(selection, || proposal.commit())
        .unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "after\n");
    assert_ne!(session.project(&key).unwrap().1, version);
    assert!(matches!(
        session.reserve(
            1,
            Launch::Kipivo {
                access: ChatAccess::WorkspaceWrite
            }
        ),
        Err(ChatError::AccessRequired)
    ));
    let (_, snapshot) = session.project(&key).unwrap();
    let selection = session.begin_selection().unwrap();
    let proposal = Proposal::prepare(
        &root,
        snapshot,
        &patch.replace("-before\n+after", "-after\n+last"),
    )
    .unwrap();
    std::fs::write(&path, "external edit\n").unwrap();
    assert_eq!(
        session.finish_review(selection, || proposal.commit()),
        Err(ChatError::AccessRequired)
    );
    assert_ne!(session.project(&key).unwrap().1, snapshot);
    assert_eq!(std::fs::read_to_string(path).unwrap(), "external edit\n");
}

#[tokio::test]
async fn project_inspection_epoch_survives_turn_activity_but_invalidates_on_reset() {
    let session = Session::default();
    let root = tempfile::tempdir().unwrap();
    let path = root.path().canonicalize().unwrap();
    let key = project_key(&path);
    session
        .select_folder(session.begin_selection().unwrap(), path.clone())
        .await
        .unwrap();
    let (_, before_turn) = session.project(&key).unwrap();
    let (lease, _, _job, _) = session.reserve(1, Launch::External {}).unwrap();
    assert_eq!(session.project(&key).unwrap().1, before_turn);
    session.write(1, "{}".into()).unwrap();
    assert_eq!(session.project(&key).unwrap().1, before_turn);
    drop(lease);
    session.reset(false).unwrap();
    assert_ne!(session.project(&key).unwrap().1, before_turn);
}
