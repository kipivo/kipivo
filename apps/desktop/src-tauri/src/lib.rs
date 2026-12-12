#![forbid(unsafe_code)]

mod auth_flow;
mod bot_browser;
mod secret_store;
mod sidecar;
mod sse_bridge;
mod tray;
mod uds_bridge;

use std::collections::HashMap;
use std::time::Duration;

use auth_flow::{LoopbackAuthPoll, LoopbackAuthStart, OAuthLoopbackManager, open_external_url};
use secret_store::LocalSecretStore;
use sidecar::{DaemonSidecarManager, DaemonSpawnSpec, DaemonStatusSnapshot};
use sse_bridge::SseBridgeManager;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use uds_bridge::{RpcBridgeResponse, proxy_rpc_over_uds};

#[tauri::command]
async fn kipivo_rpc(
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body_base64: Option<String>,
) -> Result<RpcBridgeResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        proxy_rpc_over_uds(&method, &path, headers, body_base64, None)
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

#[tauri::command]
fn kipivo_start_daemon(
    program: String,
    args: Vec<String>,
    state_dir: Option<String>,
    manager: State<'_, DaemonSidecarManager>,
) -> Result<u32, String> {
    let status = manager.status();
    if status.running
        && let Some(pid) = status.pid
    {
        return Ok(pid);
    }
    manager.spawn_managed_child(&DaemonSpawnSpec {
        program,
        args,
        state_dir,
    })
}

#[tauri::command]
fn kipivo_stop_daemon(manager: State<'_, DaemonSidecarManager>) -> bool {
    manager.shutdown_graceful(Duration::from_secs(3));
    true
}

#[tauri::command]
fn kipivo_auto_start_daemon(
    manager: State<'_, DaemonSidecarManager>,
) -> Result<DaemonStatusSnapshot, String> {
    manager.ensure_running(Duration::from_secs(4))
}

#[tauri::command]
fn kipivo_set_keep_alive(keep_alive: bool, manager: State<'_, DaemonSidecarManager>) -> bool {
    manager.set_keep_running_on_window_close(keep_alive)
}

#[tauri::command]
fn kipivo_secret_set(key: String, value: String) -> Result<(), String> {
    LocalSecretStore::open_default()?.set(&key, &value)
}

#[tauri::command]
fn kipivo_secret_get(key: String) -> Result<Option<String>, String> {
    LocalSecretStore::open_default()?.get(&key)
}

#[tauri::command]
fn kipivo_secret_delete(key: String) -> Result<bool, String> {
    LocalSecretStore::open_default()?.delete(&key)
}

#[tauri::command]
fn kipivo_secret_list() -> Result<Vec<String>, String> {
    LocalSecretStore::open_default()?.list_keys()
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
    workspace_id: String,
    after_seq: Option<u64>,
    app: AppHandle,
    sse: State<'_, SseBridgeManager>,
) -> Result<(), String> {
    sse.subscribe(workspace_id, after_seq.unwrap_or(0), None, move |frame| {
        let _ = app.emit_to("main", "kipivo://sse-event", frame);
    })
}

#[tauri::command]
fn kipivo_unsubscribe_events(sse: State<'_, SseBridgeManager>) -> bool {
    sse.stop_active();
    true
}

fn cockpit_commands() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        bot_browser::kipivo_close_bot_browsers,
        bot_browser::kipivo_bot_browser,
        kipivo_rpc,
        kipivo_open_external_url,
        kipivo_begin_oauth_loopback,
        kipivo_poll_oauth_callback,
        kipivo_daemon_status,
        kipivo_start_daemon,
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
        .manage(DaemonSidecarManager::default())
        .manage(OAuthLoopbackManager::default())
        .manage(SseBridgeManager::default())
        .setup(|app| {
            tray::setup_tray(app)?;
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
                    manager.shutdown_graceful(Duration::from_secs(3));
                }
            }
        })
        .invoke_handler(move |invoke| {
            // Never dispatch custom commands from external browser windows.
            invoke.message.webview_ref().label() == "main" && commands(invoke)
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
