use super::*;
use crate::ipc;
use kipivo_agent::AgentError;
use serde_json::json;
use tauri::ipc::InvokeError;

#[test]
fn process_frames_and_launch_profiles_match_the_contract() {
    let events = ipc::samples!(Frame {
        Ready { cwd: "/example".into() },
        Stdout { line: "sample".into() },
    });
    assert_eq!(ipc::tagged("type", events), ipc::contract()["frames"]);
    use project::Inspect;
    let inspections = ipc::samples!(Inspect {
        Files {}, Changes {}, Diff {path: "sample.txt".into()}, Preview {patch: String::new()},
    });
    let id = "4a8d9559-71be-4c68-9141-53e0150ed7e6";
    let actions = ipc::samples!(TaskAction {
        Sync {cursor: None}, Start {}, Stop {},
        Submit {id:id.into(), title:"Sample".into(), project:"selected".into(), provider:id.into(), goal:"Example".into(),due_at:None},
        Get {id:id.into()}, Cancel {id:id.into(),attempt:1}, Retry {id:id.into(),attempt:1}, Remove{id:id.into(),attempt:1},
    });
    assert_eq!(ipc::tagged("type", actions), ipc::contract()["taskActions"]);
    assert_eq!(
        ipc::tagged("type", inspections),
        ipc::contract()["inspections"]
    );
    let launches = ipc::samples!(Launch {
        Codex { prompt: String::new(), resume: None, access: ChatAccess::ReadOnly, model: None },
        Kipivo { access: ChatAccess::ReadOnly },
        Pi { access: ChatAccess::ReadOnly },
        External {},
    });
    assert_eq!(ipc::tagged("kind", launches), ipc::contract()["launches"]);
    let access = ipc::samples!(ChatAccess {
        ReadOnly,
        WorkspaceWrite,
        FullAccess
    });
    assert_eq!(json!(access), ipc::contract()["chatAccess"]);
    for kind in ["pi", "external"] {
        for key in ["bin", "args", "cwd", "prompt", "resume", "access"] {
            let mut profile = ipc::contract()["launches"][kind].clone();
            profile[key] = json!("other");
            assert!(serde_json::from_value::<Launch>(profile).is_err());
        }
    }
    assert!(
        serde_json::from_value::<Launch>(
            json!({"kind":"codex","prompt":"test","resume":null,"access":"readOnly","args":["other"]})
        )
        .is_err()
    );
    for access in [
        json!("danger-full-access"),
        json!("--sandbox"),
        json!(true),
        json!(null),
    ] {
        assert!(
            serde_json::from_value::<Launch>(
                json!({"kind": "codex", "prompt": "test", "resume": null, "access": access})
            )
            .is_err()
        );
    }
    let change: library::LibraryChange = serde_json::from_value(json!({
        "threads": [
            { "id": "t1", "content": "{\"id\":\"t1\"}" },
            { "id": "t2", "content": null }
        ],
        "projects": "[]"
    }))
    .unwrap();
    assert_eq!(change.threads.len(), 2);
    assert_eq!(change.threads[0].id, "t1");
    assert_eq!(change.threads[1].content, None);
    assert_eq!(change.projects.as_deref(), Some("[]"));
}

#[test]
fn invoke_errors_reject_with_codes_only() {
    let chat = ipc::samples!(ChatError {
        ChatBusy,
        ChatUnavailable,
        AccessRequired,
        FolderOpenFailed,
        ScratchCreateFailed,
    });
    let agent = ipc::samples!(AgentError {
        InvalidPrompt,
        FolderUnavailable,
        ProcessUnavailable,
        ProcessStartFailed,
        ProcessTimeout,
        EventTooLarge,
        ProcessFailed,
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
    let chat = Chat::default();
    tauri::async_runtime::block_on(
        chat.select_folder(chat.begin_selection().unwrap(), "private/example".into()),
    )
    .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let app = mock_builder()
        .manage(chat)
        .manage(Library(Some(directory.path().to_owned())))
        .manage(crate::terminal::Terminals::default())
        .manage(crate::account::Credentials::mock(
            "ipc",
            "https://app.example.test",
            &directory,
        ))
        .invoke_handler(crate::handler())
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let call =
        |window: &tauri::WebviewWindow<tauri::test::MockRuntime>, name: &str, body: Value| {
            get_ipc_response(
                window,
                InvokeRequest {
                    cmd: name.into(),
                    callback: CallbackFn(0),
                    error: CallbackFn(1),
                    url: window.url().unwrap(),
                    body: InvokeBody::Json(body),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.into(),
                },
            )
            .map(|body| body.deserialize::<Value>().unwrap())
        };

    let invoke = |name: &str, body: Value| call(&window, name, body);
    let contract = ipc::contract();
    let commands = contract["commands"].as_object().unwrap();
    let settings = WebviewWindowBuilder::new(&app, "settings", Default::default())
        .build()
        .unwrap();
    for (name, example) in commands {
        if name != "control_settings" {
            assert_eq!(
                call(&settings, name, example["args"].clone()),
                Err(json!("ACCESS_REQUIRED")),
                "{name}"
            );
        }
    }
    assert_eq!(
        invoke(
            "open_settings",
            json!({"locale": "en", "channel": "invalid"})
        ),
        Ok(json!(false))
    );
    assert_eq!(
        call(
            &settings,
            "control_settings",
            json!({"action":{"type":"title","locale":"zh-CN"}})
        ),
        Ok(json!(true))
    );
    let exercise = |name: &str| {
        let example = &commands[name];
        let actual = invoke(name, example["args"].clone());
        let expected = match example.get("error") {
            Some(code) => Err(code.clone()),
            None => Ok(example["ok"].clone()),
        };
        assert_eq!(actual, expected, "command {name}");
    };
    exercise("control_settings");
    exercise("load_token");
    exercise("save_token");
    exercise("confirm_token_save");
    assert!(invoke("load_token", json!({})) == Ok(commands["save_token"]["args"]["token"].clone()));
    exercise("delete_token");
    exercise("load_token");
    exercise("new_chat");
    exercise("request_chat_access");
    exercise("start_agent");
    exercise("write_agent");
    exercise("open_terminal");
    exercise("read_terminal");
    exercise("write_terminal");
    exercise("resize_terminal");
    exercise("close_terminal");
    assert_eq!(
        invoke("new_chat", json!({"clearFolder": true})),
        Ok(Value::Null)
    );
    exercise("selected_project");
    exercise("reopen_project");
    exercise("inspect_project");
    exercise("approve_patch");
    exercise("load_library");
    exercise("save_library");
    exercise("background_tasks");
    for access in ["workspaceWrite", "fullAccess"] {
        assert_eq!(
            invoke(
                "request_chat_access",
                json!({"access":access, "locale":"zh-CN"})
            ),
            Err(json!("ACCESS_REQUIRED"))
        );
    }

    // Pass a disposable directory through the same selection and command path
    // as the picker. A superseded preview must fail before any native dialog.
    let project = tempfile::tempdir().unwrap();
    let path = project.path().canonicalize().unwrap();
    let file = path.join("example.txt");
    std::fs::write(&file, "before\n").unwrap();
    let chat = app.state::<Chat>();
    let name = tauri::async_runtime::block_on(
        chat.select_folder(chat.begin_selection().unwrap(), path.clone()),
    )
    .unwrap()
    .unwrap();
    let key = invoke("selected_project", json!({})).unwrap();
    assert_eq!(key, json!(session::project_key(&path)));
    let files = json!({"key":key,"action":{"type":"files"}});
    assert_eq!(
        invoke("inspect_project", files.clone()).unwrap()["paths"],
        json!(["example.txt"])
    );
    let patch = "--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n";
    let preview = invoke(
        "inspect_project",
        json!({"key":key,"action":{"type":"preview","patch":patch}}),
    )
    .unwrap();
    assert_eq!(preview["path"], "example.txt");
    assert!(preview["revision"].is_string());
    assert_eq!(
        invoke("new_chat", json!({"clearFolder":true})),
        Ok(Value::Null)
    );
    assert!(invoke("inspect_project", files.clone()).is_err());
    assert_eq!(
        invoke("reopen_project", json!({"key":key})),
        Ok(json!(name))
    );
    assert_eq!(
        invoke(
            "approve_patch",
            json!({"key":key,"patch":patch,"revision":preview["revision"],"locale":"en"})
        ),
        Err(json!("ACCESS_REQUIRED"))
    );
    assert_eq!(std::fs::read_to_string(file).unwrap(), "before\n");
    chat.page_started();
    assert!(invoke("reopen_project", json!({"key":key})).is_err());
    assert!(invoke("inspect_project", files).is_err());
    assert_eq!(
        invoke("new_chat", json!({"clearFolder":true})),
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

#[test]
fn native_preferences_commands_round_trip_through_ipc() {
    use serde_json::Value;
    use tauri::{
        WebviewWindowBuilder,
        ipc::{CallbackFn, InvokeBody},
        test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets},
        webview::InvokeRequest,
    };

    let directory = tempfile::tempdir().unwrap();
    let app = mock_builder()
        .manage(Chat::new(Some(directory.path().join(".kipivo-dev"))))
        .manage(Library(Some(directory.path().to_owned())))
        .manage(crate::terminal::Terminals::default())
        .manage(crate::account::Credentials::mock(
            "ipc",
            "https://app.example.test",
            &directory,
        ))
        .invoke_handler(crate::handler())
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let contract = ipc::contract();
    let commands = contract["commands"].as_object().unwrap();
    for name in ["device_preferences", "model_preference"] {
        let example = &commands[name];
        let actual = get_ipc_response(
            &window,
            InvokeRequest {
                cmd: name.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: window.url().unwrap(),
                body: InvokeBody::Json(example["args"].clone()),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        )
        .map(|body| body.deserialize::<Value>().unwrap());
        assert_eq!(actual, Ok(example["ok"].clone()), "command {name}");
    }
}

#[test]
fn pi_catalog_projects_capabilities_from_the_requested_response_only() {
    use kipivo_agent::CatalogSource;
    let mut reply = json!({
        "id": "catalog", "type": "response", "command": "get_available_models", "success": true,
        "data": { "models": [{
            "provider": "google-ai-ultra", "id": "gemini-4-neon",
            "input": ["text", "image"], "reasoning": true,
            "baseUrl": "private", "headers": {"internal": "private"},
            "thinkingLevelMap": {"off": null, "minimal": null, "xhigh": "private", "other": "private"}
        }] }
    });
    let bytes = format!("{{\"type\":\"event\"}}\r\n{reply}\r\n").into_bytes();
    assert_eq!(
        json!(catalog::project(CatalogSource::Pi, bytes).unwrap()),
        ipc::contract()["piCatalog"]
    );
    for (key, value) in [
        ("id", json!("unrelated")),
        ("command", json!("get_state")),
        ("success", json!(false)),
        ("data", json!({})),
    ] {
        let previous = std::mem::replace(&mut reply[key], value);
        assert!(catalog::project(CatalogSource::Pi, serde_json::to_vec(&reply).unwrap()).is_none());
        reply[key] = previous;
    }
    assert_eq!(
        json!(catalog::project(CatalogSource::PiList, b"table".to_vec()).unwrap()),
        json!({"table":"table"})
    );
}

#[test]
fn model_discovery_limits_metadata_and_launch_options() {
    let sample = json!({"models":[{
        "slug":"gpt-example","display_name":"Example","priority":1,"visibility":"list",
        "supported_reasoning_levels":[{"effort":"high","description":"internal"}],
        "base_instructions":"internal", "model_messages":{"other":"internal"}
    }]});
    let projected = catalog::project(
        kipivo_agent::CatalogSource::Codex,
        serde_json::to_vec(&sample).unwrap(),
    )
    .unwrap();
    let result = json!(projected);
    assert!(!result.to_string().contains("internal"));
    assert_eq!(
        result["models"][0]["supported_reasoning_levels"],
        json!([{"effort":"high"}])
    );
    assert!(catalog::project(kipivo_agent::CatalogSource::Codex, vec![]).is_none());

    let mut launch = ipc::contract()["launches"]["codex"].clone();
    launch["model"] = json!({"id":"gpt-example","effort":"persistent","fast":false});
    assert!(serde_json::from_value::<Launch>(launch.clone()).is_ok());
    for option in [
        json!({"effort":"other"}),
        json!({"fast":1}),
        json!({"args":[]}),
        json!({"access":"fullAccess"}),
    ] {
        let mut invalid = launch.clone();
        invalid["model"]
            .as_object_mut()
            .unwrap()
            .extend(option.as_object().unwrap().clone());
        assert!(serde_json::from_value::<Launch>(invalid).is_err());
    }
}
