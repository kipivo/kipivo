use super::*;
use std::{
    pin::{Pin, pin},
    task::{Context, Poll, Waker},
};

fn poll_once<F: Future>(future: Pin<&mut F>) -> Poll<F::Output> {
    future.poll(&mut Context::from_waker(Waker::noop()))
}

#[test]
fn root_folder_label_is_language_neutral() {
    let root = std::path::MAIN_SEPARATOR_STR;
    let mut chat = Conversation::<u32>::default();
    assert_eq!(chat.reset(Some(root.into())), Ok(Some(root.into())));
}

#[test]
fn busy_turn_keeps_its_original_folder_until_exit() {
    let mut chat = Conversation::<u32>::default();
    let folder = PathBuf::from("private/example");
    assert_eq!(chat.reset(Some(folder.clone())), Ok(Some("example".into())));
    let cancel = chat.start(1).unwrap();
    assert_eq!(chat.reset(None), Err(ChatError::ChatBusy));
    assert_eq!(chat.start(2).unwrap_err(), ChatError::ChatBusy);
    assert_eq!(chat.folder, Some(folder));
    let stopped = chat.cancel(None).unwrap();
    assert!(*cancel.borrow());
    assert_eq!(chat.reset(None), Err(ChatError::ChatBusy));
    chat.finish(Err(AgentError::Stopped));
    assert!(*stopped.borrow());
    assert_eq!(chat.reset(None), Ok(None));
}

#[test]
fn a_late_stop_cannot_cancel_the_next_channel() {
    let mut chat = Conversation::<u32>::default();
    let first = chat.start(1).unwrap();
    let pending = chat.cancel(Some(1)).unwrap();
    assert!(*first.borrow());
    chat.finish(Err(AgentError::CodexFailed));
    assert!(!*pending.borrow());
    assert!(chat.cancel(Some(1)).is_none());

    let second = chat.start(2).unwrap();
    assert!(chat.cancel(Some(1)).is_none());
    assert!(!*second.borrow());
}

#[test]
fn a_delayed_picker_cannot_restore_a_folder_after_reset() {
    let mut chat = Conversation::<u32>::default();
    chat.reset(Some("previous".into())).unwrap();
    let revision = chat.revision;
    chat.reset(None).unwrap();
    assert_eq!(
        chat.select_folder(revision, "old".into()),
        Err(ChatError::ChatUnavailable)
    );
    assert_eq!(chat.folder, None);
    assert_eq!(
        chat.select_folder(chat.revision, "current".into()),
        Ok(Some("current".into()))
    );
}

/// Uses an integer handle and no filesystem, CLI, or WebView.
struct TestProvider;

impl Provider for TestProvider {
    type Thread = u32;

    async fn send(
        &self,
        request: Request<'_, u32>,
        mut cancel: watch::Receiver<bool>,
        mut emit: impl FnMut(Event) -> bool + Send,
    ) -> Result<u32, AgentError> {
        if request.prompt == "panic" {
            panic!("synthetic provider failure");
        }
        if request.prompt == "wait" {
            cancel.changed().await.unwrap();
            assert!(*cancel.borrow());
            return Err(AgentError::Stopped);
        }
        let next = request.thread.copied().unwrap_or_default() + 1;
        let text = format!("{}:{next}", request.directory.display());
        if !emit(Event::Working) || !emit(Event::Message { text }) {
            return Err(AgentError::Stopped);
        }
        Ok(next)
    }
}

fn turn(channel_id: u32, prompt: &str) -> Turn<'_> {
    Turn { channel_id, prompt }
}

async fn project_turn(
    chat: &Session<TestProvider>,
    channel_id: u32,
    accept_message: bool,
) -> String {
    let mut events = vec![];
    let result = chat
        .send(
            turn(channel_id, "test"),
            async || panic!("selected project must take precedence"),
            |event| {
                let accepted = accept_message || event == Event::Working;
                events.push(event);
                accepted
            },
        )
        .await;
    assert_eq!(
        result,
        if accept_message {
            Ok(2)
        } else {
            Err(TurnError::Agent(AgentError::Stopped))
        }
    );
    let [Event::Working, Event::Message { text }] = events.as_slice() else {
        panic!("expected one public message after working");
    };
    text.clone()
}

#[tokio::test]
async fn only_delivered_turns_advance_the_handle_and_reset_keeps_the_selected_folder() {
    let chat = Session::new(TestProvider);
    let revision = chat.begin_selection().unwrap();
    chat.select_folder(revision, "project".into()).unwrap();

    assert_eq!(project_turn(&chat, 1, true).await, "project:1");
    assert_eq!(project_turn(&chat, 2, false).await, "project:2");
    assert_eq!(project_turn(&chat, 3, true).await, "project:2");
    assert_eq!(chat.reset(false).unwrap().as_deref(), Some("project"));
    assert_eq!(project_turn(&chat, 4, true).await, "project:1");
}

#[tokio::test]
async fn dropping_a_turn_releases_waiters_and_preserves_the_last_handle() {
    let chat = Session::new(TestProvider);
    chat.select_folder(chat.begin_selection().unwrap(), "project".into())
        .unwrap();
    assert_eq!(project_turn(&chat, 1, true).await, "project:1");

    let mut running = Box::pin(chat.send(turn(2, "wait"), async || unreachable!(), |_| true));
    assert!(poll_once(running.as_mut()).is_pending());
    let mut stop = pin!(chat.stop(Some(2)));
    assert!(poll_once(stop.as_mut()).is_pending());
    drop(running);

    assert_eq!(poll_once(stop.as_mut()), Poll::Ready(Ok(true)));
    assert!(matches!(chat.request_close(), Close::Allow));
    assert_eq!(project_turn(&chat, 3, true).await, "project:2");
    assert_eq!(chat.reset(true), Ok(None));
}

#[tokio::test]
async fn a_provider_panic_cannot_leave_a_busy_session() {
    let chat = std::sync::Arc::new(Session::new(TestProvider));
    let worker = chat.clone();
    let task = tokio::spawn(async move {
        worker
            .send(turn(1, "panic"), async || Ok("scratch".into()), |_| true)
            .await
    });
    assert!(task.await.is_err_and(|error| error.is_panic()));
    assert_eq!(chat.reset(true), Ok(None));
    assert!(matches!(chat.request_close(), Close::Allow));
}

#[tokio::test]
async fn scratch_setup_is_reserved_for_one_turn_and_failure_releases_it() {
    let chat = Session::new(TestProvider);
    let result = chat
        .send(
            turn(1, "test"),
            async || {
                // Directory creation must not hold the session lock.
                assert!(
                    chat.state
                        .try_lock()
                        .is_ok_and(|state| state.active.is_some())
                );
                Err(ChatError::ScratchCreateFailed)
            },
            |_| true,
        )
        .await;
    assert_eq!(result, Err(TurnError::Chat(ChatError::ScratchCreateFailed)));
    assert_eq!(chat.reset(true), Ok(None));
}

#[tokio::test]
async fn stop_and_close_do_not_wait_for_scratch_creation() {
    for close in [false, true] {
        let chat = Session::new(TestProvider);
        let mut sending = pin!(chat.send(turn(1, "panic"), std::future::pending, |_| true));
        assert!(poll_once(sending.as_mut()).is_pending());
        let mut stopping = pin!(async {
            if close {
                let Close::AfterTurn(mut stopped) = chat.request_close() else {
                    panic!("closing should wait on the current turn");
                };
                stopped.changed().await.unwrap();
                *stopped.borrow()
            } else {
                chat.stop(Some(1)).await.unwrap()
            }
        });
        assert!(poll_once(stopping.as_mut()).is_pending());
        assert_eq!(
            poll_once(sending.as_mut()),
            Poll::Ready(Err(TurnError::Agent(AgentError::Stopped)))
        );
        assert_eq!(poll_once(stopping.as_mut()), Poll::Ready(true));
        if !close {
            assert_eq!(chat.reset(true), Ok(None));
        }
    }
}

#[tokio::test]
async fn stopping_and_closing_can_interrupt_an_active_provider() {
    let chat = Session::new(TestProvider);
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        for (id, close) in [(1, false), (2, true)] {
            let (result, ()) = tokio::join!(
                biased;
                chat.send(turn(id, "wait"), async || Ok("scratch".into()), |_| true),
                async {
                    assert!(matches!(chat.begin_selection(), Err(ChatError::ChatBusy)));
                    assert_eq!(chat.stop(Some(id - 1)).await, Ok(false));
                    if close {
                        let Close::AfterTurn(mut stopped) = chat.request_close() else {
                            panic!("closing should wait on the current turn");
                        };
                        assert!(matches!(chat.request_close(), Close::Waiting));
                        stopped.changed().await.unwrap();
                        assert!(*stopped.borrow());
                    } else {
                        assert_eq!(chat.stop(Some(id)).await, Ok(true));
                    }
                }
            );
            assert_eq!(result, Err(TurnError::Agent(AgentError::Stopped)));
            if close {
                assert!(matches!(chat.request_close(), Close::Waiting));
            } else {
                assert!(matches!(chat.request_close(), Close::Allow));
            }
        }
    })
    .await
    .unwrap();
}

#[test]
fn closing_outlives_a_dropped_send_and_rejects_racing_turns() {
    let chat = Session::new(TestProvider);
    let mut running = Box::pin(chat.send(turn(1, "wait"), async || Ok("scratch".into()), |_| true));
    assert!(poll_once(running.as_mut()).is_pending());
    let Close::AfterTurn(mut stopped) = chat.request_close() else {
        panic!("closing should wait on the current turn");
    };
    drop(running);
    assert!(matches!(
        poll_once(pin!(stopped.changed())),
        Poll::Ready(Ok(()))
    ));
    assert!(*stopped.borrow());
    assert!(matches!(chat.request_close(), Close::Waiting));
    assert_eq!(chat.reset(true), Err(ChatError::ChatBusy));
    let next = chat.send(
        turn(2, "test"),
        async || panic!("must reject before setup"),
        |_| true,
    );
    assert_eq!(
        poll_once(pin!(next)),
        Poll::Ready(Err(TurnError::Chat(ChatError::ChatBusy)))
    );
    chat.close_failed();
    assert_eq!(chat.reset(true), Ok(None));
    assert!(matches!(chat.request_close(), Close::Allow));
}

#[test]
fn a_picker_outlives_its_caller_and_cannot_overwrite_a_reset() {
    let session = Session::new(TestProvider);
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
        session.select_folder(ticket, "delayed".into()),
        Err(ChatError::ChatUnavailable)
    );
    assert!(session.begin_selection().is_ok());
}
