use kipivo_runner::{Home, api_url, away_enabled, focus_terminal, set_away, wire::valid_id};
#[cfg(target_os = "macos")]
use tauri::Manager;
use tauri::{State, WebviewWindow};

use crate::auth::DesktopAuth;

fn local_home(auth: &DesktopAuth) -> Option<Home> {
    auth.token().ok().flatten()?;
    let home = Home::discover().ok()?;
    let credentials = home.credentials().ok().flatten()?;
    (api_url(&credentials.api_url).ok()? == auth.origin).then_some(home)
}

pub async fn toggle(auth: &DesktopAuth, enabled: Option<bool>) -> Result<bool, &'static str> {
    let home = local_home(auth).ok_or("runnerUnavailable")?;
    if let Some(enabled) = enabled {
        set_away(&home, enabled)
            .await
            .map_err(|_| "awaySyncFailed")?;
    }
    Ok(away_enabled(&home))
}

#[tauri::command]
pub async fn desktop_away(
    window: WebviewWindow,
    auth: State<'_, DesktopAuth>,
    enabled: Option<bool>,
) -> Result<bool, &'static str> {
    if window.label() != "main" {
        return Err("invalidWindow");
    }
    toggle(&auth, enabled).await
}

#[tauri::command]
pub async fn desktop_focus_terminal(
    window: WebviewWindow,
    auth: State<'_, DesktopAuth>,
    approval_id: String,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("invalidWindow");
    }
    let home = local_home(&auth).ok_or("runnerUnavailable")?;
    tauri::async_runtime::spawn_blocking(move || focus_terminal(&home, &approval_id))
        .await
        .map_err(|_| "terminalUnavailable")?
        .map_err(|_| "terminalUnavailable")
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalNotice {
    approval_id: String,
    title: String,
    body: String,
    approve_label: Option<String>,
}

#[tauri::command]
pub async fn desktop_notify_terminal_approval(
    window: WebviewWindow,
    auth: State<'_, DesktopAuth>,
    notice: TerminalNotice,
) -> Result<Option<&'static str>, &'static str> {
    if window.label() != "main"
        || !valid_id(&notice.approval_id)
        || !local_home(&auth).is_some_and(|home| away_enabled(&home))
    {
        return Ok(None);
    }
    #[cfg(target_os = "macos")]
    {
        use mac_notification_sys::{MainButton, Notification, NotificationResponse};
        let identifier = window.config().identifier.clone();
        let response = tauri::async_runtime::spawn_blocking(move || {
            mac_notification_sys::set_application(&identifier).ok()?;
            let mut options = Notification::new();
            options.wait_for_click(true);
            if let Some(label) = notice.approve_label.as_deref() {
                options.main_button(MainButton::SingleAction(label));
            }
            let answer = mac_notification_sys::send_notification(
                &notice.title,
                None,
                &notice.body,
                Some(&options),
            )
            .ok()?;
            match answer {
                NotificationResponse::Click => Some("open"),
                NotificationResponse::ActionButton(label)
                    if Some(&label) == notice.approve_label.as_ref() =>
                {
                    Some("approve")
                }
                _ => None,
            }
        })
        .await
        .ok()
        .flatten();
        if response == Some("open") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        Ok(response)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (notice.title, notice.body, notice.approve_label);
        Ok(None)
    }
}
