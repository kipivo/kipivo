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
    method == "POST"
        && matches!(
            path,
            "/rpc/botWorkbench/choices"
                | "/rpc/botWorkbench/chat"
                | "/rpc/botWorkbench/stop"
                | "/rpc/botWorkbench/progress"
        )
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
// The renderer supplies only inert text. A native save dialog supplies the
// path, and the editor and arguments are fixed by the host.
fn editor_target(path: &std::path::Path) -> bool {
    path.is_absolute()
        && path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("txt"))
        && path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| !n.starts_with('.') && !n.contains([':', '\r', '\n']))
}

#[tauri::command]
pub async fn kipivo_edit_reply(
    user_id: String,
    manager: State<'_, DaemonSidecarManager>,
    text: String,
) -> Result<&'static str, String> {
    manager.authorize_user(&user_id)?;
    if text.trim().is_empty() || text.contains('\0') || text.encode_utf16().count() > 12_000 {
        return Err("Invalid text".into());
    }
    let Some(dest) = rfd::AsyncFileDialog::new()
        .set_file_name("Kipivo.txt")
        .add_filter("Text", &["txt"])
        .save_file()
        .await
    else {
        return Ok("cancelled");
    };
    let path = dest.path();
    if !editor_target(path) {
        return Err("Choose a text file".into());
    }
    let state = manager.authorize_user(&user_id)?;
    write_export(path, std::path::Path::new(&state), text.as_bytes())?;
    #[cfg(target_os = "macos")]
    let mut editor = {
        let mut cmd = std::process::Command::new("/usr/bin/open");
        cmd.arg("-e");
        cmd
    };
    #[cfg(target_os = "windows")]
    let mut editor = std::process::Command::new(r"C:\Windows\System32\notepad.exe");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut editor = std::process::Command::new("/usr/bin/gedit");
    if let Ok(mut child) = editor
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
    {
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok("opened")
    } else {
        Ok("saved")
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn edit_reply_is_limited_to_new_plain_text_targets() {
        let dir = std::env::temp_dir();
        assert!(editor_target(&dir.join("reply.txt")));
        for name in [
            "test.txt.command",
            "test.md",
            ".secret.txt",
            "stream:bad.txt",
            "reply.txt.app",
        ] {
            assert!(!editor_target(&dir.join(name)));
        }
        assert!(!editor_target(std::path::Path::new("relative.txt")));
    }
    use super::*;
    #[test]
    fn chat_window_only_accepts_scoped_chat_calls() {
        assert!(allow_float_rpc("POST", "/rpc/botWorkbench/chat"));
        assert!(allow_float_rpc("POST", "/rpc/botWorkbench/stop"));
        assert!(allow_float_rpc("POST", "/rpc/botWorkbench/progress"));
        assert!(!allow_float_rpc("POST", "/rpc/bots/progress"));
        for path in [
            "/rpc/bots/stop",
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

// Only the current application is eligible. No command or path is accepted.
#[tauri::command]
pub fn kipivo_login_item(enabled: Option<bool>) -> Result<&'static str, String> {
    #[cfg(target_os = "macos")]
    {
        use smappservice_rs::{AppService, ServiceStatus, ServiceType};
        let service = AppService::new(ServiceType::MainApp);
        if let Some(on) = enabled {
            if on {
                service.register()
            } else {
                service.unregister()
            }
            .map_err(|_| "Login item update failed".to_string())?;
        }
        Ok(match service.status() {
            ServiceStatus::NotRegistered => "off",
            ServiceStatus::Enabled => "enabled",
            ServiceStatus::RequiresApproval => "approval",
            ServiceStatus::NotFound => "unavailable",
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = enabled;
        Ok("unsupported")
    }
}
