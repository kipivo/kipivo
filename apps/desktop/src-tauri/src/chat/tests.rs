use super::*;
use crate::ipc;
use kipivo_agent::AgentError;
use serde_json::json;
use tauri::ipc::InvokeError;

#[test]
fn only_public_events_cross_the_bridge() {
    let events = ipc::samples!(Event {
        Working,
        Message { text: "Hello".into() },
    });
    assert_eq!(ipc::tagged("type", events), ipc::contract()["events"]);
}

#[test]
fn invoke_errors_reject_with_codes_only() {
    let chat = ipc::samples!(ChatError {
        ChatBusy,
        ChatUnavailable,
        FolderOpenFailed,
        ScratchCreateFailed,
    });
    let agent = ipc::samples!(AgentError {
        InvalidPrompt,
        FolderUnavailable,
        CodexUnavailable,
        CodexStartFailed,
        CodexTimeout,
        CodexEventTooLarge,
        CodexFailed,
        Stopped,
    });
    let contract = ipc::contract();
    assert_eq!(
        json!(chat.map(|e| InvokeError::from(TurnError::Chat(e)).0)),
        contract["errors"]["chat"]
    );
    assert_eq!(
        json!(agent.map(|e| InvokeError::from(TurnError::Agent(e)).0)),
        contract["errors"]["agent"]
    );
}

#[test]
fn the_registered_commands_accept_webview_arguments_without_a_live_account_or_agent() {
    use serde_json::Value;
    use tauri::{
        WebviewWindowBuilder,
        ipc::{CallbackFn, InvokeBody},
        test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets},
        webview::InvokeRequest,
    };

    // A synthetic selection avoids creating the application scratch directory.
    let chat = Chat::new(Codex);
    chat.select_folder(chat.begin_selection().unwrap(), "private/example".into())
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let app = mock_builder()
        .manage(chat)
        .manage(crate::account::Credentials::mock(
            "ipc",
            "https://app.example.test",
            &directory,
        ))
        .invoke_handler(crate::commands().invoke_handler())
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let invoke = |name: &str, body: Value| {
        get_ipc_response(
            &window,
            InvokeRequest {
                cmd: name.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        )
        .map(|body| body.deserialize::<Value>().unwrap())
    };

    let contract = ipc::contract();
    let commands = contract["commands"].as_object().unwrap();
    let exercise = |name: &str| {
        let example = &commands[name];
        let actual = invoke(name, example["args"].clone());
        let expected = match example.get("error") {
            Some(code) => Err(code.clone()),
            None => Ok(example["ok"].clone()),
        };
        assert_eq!(actual, expected, "command {name}");
    };
    exercise("load_token");
    exercise("save_token");
    exercise("confirm_token_save");
    assert!(invoke("load_token", json!({})) == Ok(commands["save_token"]["args"]["token"].clone()));
    exercise("delete_token");
    exercise("load_token");
    exercise("new_chat");
    exercise("send_message");
    assert_eq!(
        invoke("new_chat", json!({"clearFolder": true})),
        Ok(Value::Null)
    );

    // Exercise the actual picker command without opening a system dialog.
    let (cancel, stopped) = app.state::<Chat>().start_test_turn(43);
    let mut worker = cancel.clone();
    tauri::async_runtime::spawn(async move {
        if worker.changed().await.is_ok() {
            stopped.send_replace(true);
        }
    });
    exercise("choose_folder");
    assert_eq!(
        invoke("new_chat", json!({"clearFolder": true})),
        Err(json!("CHAT_BUSY"))
    );
    // If the optional channelId ever stops deserializing, a stale stop targets the active turn.
    exercise("stop_reply");
    assert!(!*cancel.borrow());
    assert_eq!(
        invoke("stop_reply", json!({"channelId": null})),
        Ok(json!(true))
    );
    assert!(*cancel.borrow());
}
