#![forbid(unsafe_code)]

mod auth_flow;
mod bot_browser;
mod secret_store;
mod sidecar;
mod sse_bridge;
mod tray;
mod uds_bridge;
mod workbench;

use std::collections::HashMap;
use std::time::Duration;

use auth_flow::{LoopbackAuthPoll, LoopbackAuthStart, OAuthLoopbackManager, open_external_url};
use secret_store::LocalSecretStore;
use sidecar::{DaemonSidecarManager, DaemonStatusSnapshot};
use sse_bridge::SseBridgeManager;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use uds_bridge::{RpcBridgeResponse, proxy_rpc_over_uds};

#[tauri::command]
async fn kipivo_rpc(
    window: tauri::WebviewWindow,
    user_id: String,
    manager: State<'_, DaemonSidecarManager>,
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body_base64: Option<String>,
) -> Result<RpcBridgeResponse, String> {
    let floating = window.label() == workbench::FLOAT;
    if floating && !workbench::allow_float_rpc(&method, &path) {
        return Err("Not allowed".into());
    }
    let headers = if floating {
        HashMap::from([("content-type".into(), "application/json".into())])
    } else {
        headers
    };
    let dir = manager.authorize_user(&user_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        proxy_rpc_over_uds(&method, &path, headers, body_base64, Some(&dir))
    })
    .await
    .map_err(|_| "Local RPC worker stopped".to_string())?
}

#[tauri::command]
fn kipivo_open_external_url(url: String) -> Result<(), String> {
    open_external_url(&url)
}

#[tauri::command]
fn kipivo_begin_oauth_loopback(
    manager: State<'_, OAuthLoopbackManager>,
) -> Result<LoopbackAuthStart, String> {
    manager.begin(Duration::from_secs(180))
}

#[tauri::command]
fn kipivo_cancel_oauth_loopback(callback_id: String, manager: State<'_, OAuthLoopbackManager>) {
    manager.cancel(&callback_id);
}

#[tauri::command]
fn kipivo_poll_oauth_callback(
    callback_id: String,
    manager: State<'_, OAuthLoopbackManager>,
) -> LoopbackAuthPoll {
    manager.poll(&callback_id)
}

#[tauri::command]
fn kipivo_daemon_status(manager: State<'_, DaemonSidecarManager>) -> DaemonStatusSnapshot {
    manager.status()
}

// The login credential must never be selectable as a model provider secret.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopLogin {
    user_id: String,
    expires_at_ms: u64,
    access_token: Option<String>,
}

#[tauri::command]
fn kipivo_select_account(
    app: AppHandle,
    user_id: Option<String>,
    expires_at_ms: Option<u64>,
    access_token: Option<String>,
    refreshing: Option<bool>,
    manager: State<'_, DaemonSidecarManager>,
    sse: State<'_, SseBridgeManager>,
) -> Result<Option<String>, String> {
    let Some(id) = user_id else {
        workbench::close(&app);
        sse.stop_active();
        bot_browser::kipivo_close_bot_browsers();
        manager.clear_login();
        manager.select_account(None)?;
        return Ok(None);
    };
    let refresh = refreshing.unwrap_or(false);
    if refresh {
        manager.authorize_user(&id)?;
    }
    let dir = sidecar::profile_dir(&id)?;
    let vault = LocalSecretStore::at_path(std::path::Path::new(&dir).join("desktop-session.json"));
    let login = if let Some(expires_at_ms) = expires_at_ms {
        DesktopLogin {
            user_id: id.clone(),
            expires_at_ms,
            access_token,
        }
    } else {
        serde_json::from_str::<DesktopLogin>(&vault.get("session")?.ok_or("Sign in required")?)
            .map_err(|_| "Invalid login")?
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "System clock unavailable")?
        .as_millis();
    if login.user_id != id || u128::from(login.expires_at_ms) <= now {
        return Err("Sign in required".into());
    }
    if expires_at_ms.is_some() {
        vault.set(
            "session",
            &serde_json::to_string(&login).map_err(|_| "Invalid login")?,
        )?;
    }
    if !refresh {
        workbench::close(&app);
        sse.stop_active();
        bot_browser::kipivo_close_bot_browsers();
        manager.select_account(Some(&id))?;
    }
    Ok(login.access_token)
}

fn account_vault(
    manager: &DaemonSidecarManager,
    user_id: &str,
) -> Result<LocalSecretStore, String> {
    let dir = manager.authorize_user(user_id)?;
    Ok(LocalSecretStore::at_path(
        std::path::Path::new(&dir).join("secrets.vault.json"),
    ))
}

#[tauri::command]
fn kipivo_stop_daemon(manager: State<'_, DaemonSidecarManager>) -> bool {
    manager.shutdown_graceful(Duration::from_secs(3));
    true
}

#[tauri::command]
fn kipivo_auto_start_daemon(
    user_id: String,
    manager: State<'_, DaemonSidecarManager>,
) -> Result<DaemonStatusSnapshot, String> {
    manager.authorize_user(&user_id)?;
    manager.ensure_running(Duration::from_secs(4))
}

#[tauri::command]
fn kipivo_set_keep_alive(keep_alive: bool, manager: State<'_, DaemonSidecarManager>) -> bool {
    manager.set_keep_running_on_window_close(keep_alive)
}

#[tauri::command]
fn kipivo_secret_set(
    user_id: String,
    manager: State<'_, DaemonSidecarManager>,
    key: String,
    value: String,
) -> Result<(), String> {
    account_vault(&manager, &user_id)?.set(&key, &value)
}

#[tauri::command]
fn kipivo_secret_get(
    user_id: String,
    manager: State<'_, DaemonSidecarManager>,
    key: String,
) -> Result<Option<String>, String> {
    account_vault(&manager, &user_id)?.get(&key)
}

#[tauri::command]
fn kipivo_secret_delete(
    user_id: String,
    manager: State<'_, DaemonSidecarManager>,
    key: String,
) -> Result<bool, String> {
    account_vault(&manager, &user_id)?.delete(&key)
}

#[tauri::command]
fn kipivo_secret_list(
    user_id: String,
    manager: State<'_, DaemonSidecarManager>,
) -> Result<Vec<String>, String> {
    account_vault(&manager, &user_id)?.list_keys()
}

#[tauri::command]
async fn kipivo_pick_folder() -> Result<Option<String>, String> {
    rfd::AsyncFileDialog::new()
        .pick_folder()
        .await
        .map(|folder| {
            folder
                .path()
                .to_str()
                .map(str::to_owned)
                .ok_or_else(|| "Folder path is not valid UTF-8".to_owned())
        })
        .transpose()
}

#[tauri::command]
fn kipivo_subscribe_events(
    subscription_id: String,
    user_id: String,
    manager: State<'_, DaemonSidecarManager>,
    workspace_id: String,
    after_seq: Option<u64>,
    app: AppHandle,
    sse: State<'_, SseBridgeManager>,
) -> Result<(), String> {
    sse.subscribe(
        subscription_id.clone(),
        workspace_id,
        after_seq.unwrap_or(0),
        Some(manager.authorize_user(&user_id)?),
        move |frame| {
            let _ = app.emit_to(
                "main",
                "kipivo://sse-event",
                serde_json::json!({"userId":user_id,"subscriptionId":subscription_id,"frame":frame}),
            );
        },
    )
}

#[tauri::command]
fn kipivo_unsubscribe_events(subscription_id: String, sse: State<'_, SseBridgeManager>) -> bool {
    sse.unsubscribe(&subscription_id)
}

fn cockpit_commands() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        bot_browser::kipivo_close_bot_browsers,
        bot_browser::kipivo_bot_browser,
        kipivo_rpc,
        workbench::kipivo_open_main,
        workbench::kipivo_open_chat,
        workbench::kipivo_shortcut_available,
        workbench::kipivo_login_item,
        workbench::kipivo_export_result,
        workbench::kipivo_edit_reply,
        kipivo_open_external_url,
        kipivo_begin_oauth_loopback,
        kipivo_cancel_oauth_loopback,
        kipivo_poll_oauth_callback,
        kipivo_daemon_status,
        kipivo_select_account,
        kipivo_auto_start_daemon,
        kipivo_stop_daemon,
        kipivo_set_keep_alive,
        kipivo_secret_set,
        kipivo_secret_get,
        kipivo_secret_delete,
        kipivo_secret_list,
        kipivo_pick_folder,
        kipivo_subscribe_events,
        kipivo_unsubscribe_events
    ]
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let commands = cockpit_commands();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(DaemonSidecarManager::default())
        .manage(OAuthLoopbackManager::default())
        .manage(SseBridgeManager::default())
        .setup(|app| {
            tray::setup_tray(app)?;
            workbench::register(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let manager = window.state::<DaemonSidecarManager>();
                if manager.keep_running_on_window_close() {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    workbench::close(window.app_handle());
                    manager.shutdown_graceful(Duration::from_secs(3));
                }
            }
        })
        .invoke_handler(move |invoke| {
            // Never dispatch custom commands from external browser windows.
            let label = invoke.message.webview_ref().label();
            (label == "main"
                || (label == workbench::FLOAT
                    && matches!(invoke.message.command(), "kipivo_rpc" | "kipivo_open_main")))
                && commands(invoke)
        })
        .build(tauri::generate_context!())
        .expect("error while building Kipivo Desktop");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let sse = app_handle.state::<SseBridgeManager>();
            sse.stop_active();
            let manager = app_handle.state::<DaemonSidecarManager>();
            manager.shutdown_graceful(Duration::from_secs(3));
        }
    });
}
