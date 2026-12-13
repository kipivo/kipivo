use crate::sidecar::DaemonSidecarManager;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::io::Write;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
pub const FLOAT: &str = "bot-float";
const KEY: &str = "CmdOrCtrl+Shift+Space";

pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(FLOAT) {
        let _ = window.destroy();
    }
}
pub fn register(app: &AppHandle) {
    // An occupied shortcut must not prevent app startup or opening the window manually.
    let _ = app.global_shortcut().on_shortcut(KEY, |app, _, event| {
        if event.state == ShortcutState::Pressed {
            if let Some(window) = app.get_webview_window(FLOAT)
                && window.is_focused().unwrap_or(false)
            {
                let _ = window.hide();
                return;
            }
            let _ = app.emit_to("main", "kipivo://floating-chat", ());
        }
    });
}
#[tauri::command]
pub fn kipivo_shortcut_available(app: AppHandle) -> bool {
    app.global_shortcut().is_registered(KEY)
}
#[tauri::command]
pub async fn kipivo_open_chat(
    app: AppHandle,
    manager: State<'_, DaemonSidecarManager>,
    user_id: String,
) -> Result<(), String> {
    manager.authorize_user(&user_id)?;
    let chat = if let Some(window) = app.get_webview_window(FLOAT) {
        window
    } else {
        WebviewWindowBuilder::new(&app, FLOAT, WebviewUrl::default())
            .title("Kipivo")
            .inner_size(448., 552.)
            .min_inner_size(350., 340.)
            .center()
            .always_on_top(true)
            .visible(false)
            .on_navigation(|url| {
                let trusted = matches!(
                    (url.scheme(), url.host_str()),
                    ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
                );
                let dev = cfg!(debug_assertions)
                    && url.origin().ascii_serialization() == "http://127.0.0.1:1420";
                (trusted || dev) && matches!(url.path(), "/" | "/index.html")
            })
            .build()
            .map_err(|_| "Window unavailable")?
    };
    if manager.authorize_user(&user_id).is_err() {
        let _ = chat.destroy();
        return Err("Account changed".into());
    }
    chat.unminimize()
        .and_then(|_| chat.show())
        .and_then(|_| chat.set_focus())
        .map_err(|_| "Window unavailable".to_owned())
}
#[tauri::command]
pub fn kipivo_open_main(
    app: AppHandle,
    user_id: String,
    bot_id: String,
    workspace_id: String,
    thread_id: Option<String>,
    manager: State<'_, DaemonSidecarManager>,
) -> Result<(), String> {
    manager.authorize_user(&user_id)?;
    let main = app
        .get_webview_window("main")
        .ok_or("Cockpit unavailable")?;
    main.unminimize()
        .and_then(|_| main.show())
        .and_then(|_| main.set_focus())
        .map_err(|_| "Cockpit unavailable")?;
    let link = serde_json::json!({"userId":user_id,"botId":bot_id,"workspaceId":workspace_id,"threadId":thread_id});
    main.emit("kipivo://floating-open", link)
        .map_err(|_| "Cockpit unavailable")?;
    if let Some(window) = app.get_webview_window(FLOAT) {
        let _ = window.hide();
    }
    Ok(())
}
pub fn allow_float_rpc(method: &str, path: &str) -> bool {
    method == "POST" && matches!(path, "/rpc/botWorkbench/choices" | "/rpc/botWorkbench/chat")
}
fn write_export(
    path: &std::path::Path,
    profile: &std::path::Path,
    data: &[u8],
) -> Result<(), String> {
    let root = profile
        .parent()
        .and_then(|users| users.parent())
        .and_then(|dir| dir.canonicalize().ok())
        .ok_or("Invalid location")?;
    let folder = path
        .parent()
        .and_then(|dir| dir.canonicalize().ok())
        .ok_or("Invalid destination")?;
    if folder.starts_with(root) {
        return Err("Private destination".into());
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|_| "Choose a new filename")?;
    file.write_all(data)
        .map_err(|_| "Export failed".to_string())
}
#[tauri::command]
pub async fn kipivo_export_result(
    user_id: String,
    manager: State<'_, DaemonSidecarManager>,
    name: String,
    base64: String,
) -> Result<bool, String> {
    manager.authorize_user(&user_id)?;
    if name.is_empty()
        || name.contains(['\\', '/', '\0', '\n', '\r'])
        || name.starts_with('.')
        || name.len() > 240
        || base64.len() > 12 * 1024 * 1024
    {
        return Err("Invalid export".into());
    }
    let Some(dest) = rfd::AsyncFileDialog::new()
        .set_file_name(name)
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let state = manager.authorize_user(&user_id)?;
    let data = STANDARD.decode(base64).map_err(|_| "Invalid data")?;
    write_export(dest.path(), std::path::Path::new(&state), &data)?;
    Ok(true)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chat_window_only_accepts_two_rpc_calls() {
        assert!(allow_float_rpc("POST", "/rpc/botWorkbench/chat"));
        for path in [
            "/rpc/bots/execute",
            "/rpc/botWorkbench/read",
            "/rpc/approvals/respond",
            "/rpc/botWorkbench/chat/../read",
        ] {
            assert!(!allow_float_rpc("POST", path));
        }
        assert!(!allow_float_rpc("GET", "/rpc/botWorkbench/chat"));
    }
    #[test]
    fn exports_do_not_replace_files_or_write_into_other_accounts() {
        use std::fs;
        let base = std::env::temp_dir().join(format!("kipivo-export-{}", std::process::id()));
        fs::create_dir(&base).unwrap();
        let profile = base.join("state/users/me");
        let other = base.join("state/users/them");
        fs::create_dir_all(&profile).unwrap();
        fs::create_dir_all(&other).unwrap();
        let file = base.join("new.txt");
        write_export(&file, &profile, b"one").unwrap();
        assert!(write_export(&file, &profile, b"two").is_err());
        assert!(write_export(&other.join("bad"), &profile, b"two").is_err());
        assert_eq!(fs::read(file).unwrap(), b"one");
        fs::remove_dir_all(base).unwrap();
    }
}
