use std::{fs, path::PathBuf, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder,
    menu::{Menu, MenuItem},
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

const DEFAULT_SHORTCUT: &str = "CommandOrControl+Shift+K";
pub const WINDOW: &str = "dispatch";

#[derive(Clone, Serialize)]
pub struct Draft {
    project: String,
    workspace: Option<String>,
    text: String,
}

pub struct Dispatch {
    config: PathBuf,
    shortcut: Mutex<String>,
    draft: Mutex<Option<Draft>>,
    menu: Menu<tauri::Wry>,
    reviews: Mutex<Vec<MenuItem<tauri::Wry>>>,
}

impl Dispatch {
    pub fn install(app: &AppHandle, config: PathBuf, menu: Menu<tauri::Wry>) -> tauri::Result<()> {
        let shortcut = fs::read_to_string(config.join("dispatch-shortcut"))
            .ok()
            .filter(|value| value.len() <= 80 && value.parse::<Shortcut>().is_ok())
            .unwrap_or_else(|| DEFAULT_SHORTCUT.into());
        if let Err(error) = app.global_shortcut().register(shortcut.as_str()) {
            eprintln!("Could not register the Kipivo shortcut: {error}");
        }
        app.manage(Self {
            config,
            shortcut: Mutex::new(shortcut),
            draft: Mutex::new(None),
            menu,
            reviews: Mutex::new(Vec::new()),
        });
        WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html".into()))
            .title("Kipivo")
            .decorations(false)
            .always_on_top(true)
            .center()
            .inner_size(560.0, 660.0)
            .min_inner_size(360.0, 400.0)
            .visible(false)
            .skip_taskbar(true)
            .build()?;
        Ok(())
    }
}

fn draft(url: &url::Url) -> Option<Draft> {
    if url.scheme() != "kipivo"
        || url.host_str() != Some("prompt")
        || !matches!(url.path(), "" | "/")
        || url.port().is_some()
        || url.password().is_some()
        || !url.username().is_empty()
        || url.fragment().is_some()
        || url.as_str().len() > 100_000
    {
        return None;
    }
    let mut project = None;
    let mut workspace = None;
    let mut text = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "project" if project.is_none() && (1..=800).contains(&value.len()) => {
                project = Some(value.into_owned())
            }
            "workspace" if workspace.is_none() && value.len() == 36 => {
                workspace = Some(value.into_owned())
            }
            "text"
                if text.is_none()
                    && !value.trim().is_empty()
                    && value.encode_utf16().count() <= 32_000
                    && !value.contains('\0') =>
            {
                text = Some(value.into_owned())
            }
            _ => return None,
        }
    }
    Some(Draft {
        project: project?,
        workspace,
        text: text?,
    })
}

pub fn accept(app: &AppHandle, url: &url::Url) -> bool {
    if url.scheme() != "kipivo" || url.host_str() != Some("prompt") {
        return false;
    }
    let Some(parsed) = draft(url) else {
        return true;
    };
    if let Some(state) = app.try_state::<Dispatch>()
        && let Ok(mut pending) = state.draft.lock()
    {
        *pending = Some(parsed);
    }
    show(app);
    let _ = app.emit_to(WINDOW, "desktop-dispatch-draft", ());
    true
}

pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
pub fn desktop_open_dispatch(app: AppHandle) {
    show(&app);
}

#[tauri::command]
pub fn desktop_close_dispatch(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != WINDOW {
        return Err("Invalid dispatch window".into());
    }
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn desktop_take_dispatch_draft(
    window: tauri::WebviewWindow,
    state: tauri::State<Dispatch>,
) -> Option<Draft> {
    if window.label() != WINDOW {
        return None;
    }
    state.draft.lock().ok()?.take()
}

#[tauri::command]
pub fn desktop_dispatch_shortcut(
    app: AppHandle,
    state: tauri::State<Dispatch>,
    value: Option<String>,
) -> Result<String, String> {
    let mut current = state.shortcut.lock().map_err(|_| "Shortcut unavailable")?;
    if let Some(value) = value {
        let candidate = value.parse::<Shortcut>().map_err(|_| "Invalid shortcut")?;
        let previous = current
            .parse::<Shortcut>()
            .map_err(|_| "Invalid existing shortcut")?;
        if candidate == previous {
            return Ok(current.clone());
        }
        if value.len() > 80
            || !(value.contains("Command")
                || value.contains("Control")
                || value.contains("Ctrl")
                || value.contains("Alt")
                || value.contains("Super"))
        {
            return Err("Choose a shortcut with a system modifier".into());
        }
        app.global_shortcut()
            .register(candidate)
            .map_err(|error| error.to_string())?;
        let saved = fs::create_dir_all(&state.config)
            .and_then(|()| fs::write(state.config.join("dispatch-shortcut"), &value));
        if saved.is_err() {
            let _ = app.global_shortcut().unregister(candidate);
            return Err("Could not save shortcut".into());
        }
        let _ = app.global_shortcut().unregister(previous);
        *current = value;
    }
    Ok(current.clone())
}

#[derive(Deserialize)]
pub struct Review {
    workspace_id: String,
    project_id: String,
    task_id: String,
    run_id: String,
    title: String,
    checks: String,
}

#[tauri::command]
pub fn desktop_tray_reviews(
    window: tauri::WebviewWindow,
    state: tauri::State<Dispatch>,
    reviews: Vec<Review>,
) -> Result<(), String> {
    if window.label() != "main" || reviews.len() > 5 {
        return Err("Invalid tray update".into());
    }
    let mut current = state.reviews.lock().map_err(|_| "Tray unavailable")?;
    for item in current.drain(..) {
        state
            .menu
            .remove(&item)
            .map_err(|error| error.to_string())?;
    }
    for (index, review) in reviews.into_iter().enumerate() {
        let ids = [
            &review.workspace_id,
            &review.project_id,
            &review.task_id,
            &review.run_id,
        ];
        if ids.iter().any(|id| !valid_id(id)) {
            continue;
        }
        let id = format!("review:{}:{}:{}:{}", ids[0], ids[1], ids[2], ids[3]);
        let label: String = review
            .title
            .chars()
            .chain(" · ".chars())
            .chain(review.checks.chars())
            .filter(|ch| !ch.is_control())
            .take(100)
            .collect();
        let item = MenuItem::with_id(&window, id, label, true, None::<&str>)
            .map_err(|error| error.to_string())?;
        state
            .menu
            .insert(&item, 1 + index)
            .map_err(|error| error.to_string())?;
        current.push(item);
    }
    Ok(())
}

fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
}

pub fn open_review(app: &AppHandle, id: &str) {
    let parts: Vec<_> = id.split(':').collect();
    if let ["review", workspace, project, task, run] = parts.as_slice()
        && [workspace, project, task, run]
            .iter()
            .all(|id| valid_id(id))
    {
        super::show(app);
        let path =
            format!("/console/workspaces/{workspace}/projects/{project}/tasks/{task}/runs/{run}");
        let _ = app.emit_to("main", "desktop-dispatch-review", path);
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn desktop_capture_screenshot(
    window: tauri::WebviewWindow,
) -> Result<Option<Vec<u8>>, String> {
    if window.label() != WINDOW {
        return Err("Invalid dispatch window".into());
    }
    let path = tempfile::tempdir().map_err(|_| "Could not stage screenshot")?;
    let file = path.path().join("capture.png");
    window.hide().map_err(|_| "Could not hide dispatch")?;
    let capture = file.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        std::process::Command::new("/usr/sbin/screencapture")
            .args(["-i", "-x"])
            .arg(capture)
            .status()
    })
    .await;
    let _ = window.show();
    let _ = window.set_focus();
    result
        .map_err(|_| "Could not capture screenshot")?
        .map_err(|_| "Could not capture screenshot")?;
    if !file.is_file() {
        return Ok(None);
    }
    if fs::metadata(&file)
        .map_err(|_| "Could not read screenshot")?
        .len()
        > 10 * 1024 * 1024
    {
        return Err("Screenshot is too large".into());
    }
    fs::read(file)
        .map(Some)
        .map_err(|_| "Could not read screenshot".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_bounded_prompt_link_query() {
        let make = |value: &str| url::Url::parse(value).unwrap();
        assert!(draft(&make("kipivo://prompt?project=demo&text=Review+this")).is_some());
        assert!(draft(&make("kipivo://prompt?project=demo&text=Review&text=Run")).is_none());
        assert!(draft(&make("kipivo://auth/callback?project=demo&text=Run")).is_none());
        assert!(draft(&make("kipivo://prompt?project=demo&text=Review&execute=1")).is_none());
    }
}
