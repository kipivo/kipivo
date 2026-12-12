use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{App, AppHandle, Emitter, Manager, Runtime};

use crate::sidecar::DaemonSidecarManager;

pub const MENU_QUICK_ACCESS: &str = "bot_quick_access";
pub const MENU_SHOW_COCKPIT: &str = "show_cockpit";
pub const MENU_TOGGLE_KEEP_ALIVE: &str = "toggle_keep_alive";
pub const MENU_QUIT_COMPLETELY: &str = "quit_completely";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayAction {
    QuickAccess,
    ShowCockpit,
    ToggleKeepAlive,
    QuitCompletely,
}

pub fn parse_tray_action(menu_id: &str) -> Option<TrayAction> {
    match menu_id {
        MENU_QUICK_ACCESS => Some(TrayAction::QuickAccess),
        MENU_SHOW_COCKPIT => Some(TrayAction::ShowCockpit),
        MENU_TOGGLE_KEEP_ALIVE => Some(TrayAction::ToggleKeepAlive),
        MENU_QUIT_COMPLETELY => Some(TrayAction::QuitCompletely),
        _ => None,
    }
}

pub fn setup_tray<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
    let quick_item = MenuItem::with_id(
        app,
        MENU_QUICK_ACCESS,
        "Bot Quick Access",
        true,
        None::<&str>,
    )?;
    let show_item = MenuItem::with_id(
        app,
        MENU_SHOW_COCKPIT,
        "Open Kipivo Cockpit",
        true,
        None::<&str>,
    )?;
    let keep_alive_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_KEEP_ALIVE,
        "Toggle Keep Core Alive on Close",
        true,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(
        app,
        MENU_QUIT_COMPLETELY,
        "Quit Completely (Stop Core & Runner)",
        true,
        None::<&str>,
    )?;

    let menu = Menu::with_items(
        app,
        &[&quick_item, &show_item, &keep_alive_item, &quit_item],
    )?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Kipivo Local Core")
        .on_menu_event(|app_handle, event| {
            handle_tray_menu_event(app_handle, event.id.as_ref());
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    let _tray = builder.build(app)?;
    Ok(())
}

fn handle_tray_menu_event<R: Runtime>(app_handle: &AppHandle<R>, menu_id: &str) {
    let Some(action) = parse_tray_action(menu_id) else {
        return;
    };

    match action {
        TrayAction::ShowCockpit | TrayAction::QuickAccess => {
            if let Some(window) = app_handle.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
                if action == TrayAction::QuickAccess {
                    let _ = window.emit("kipivo://bot-quick-access", ());
                }
            }
        }
        TrayAction::ToggleKeepAlive => {
            let manager = app_handle.state::<DaemonSidecarManager>();
            let next = !manager.keep_running_on_window_close();
            manager.set_keep_running_on_window_close(next);
        }
        TrayAction::QuitCompletely => {
            let manager = app_handle.state::<DaemonSidecarManager>();
            manager.shutdown_graceful(Duration::from_secs(3));
            app_handle.exit(0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_action_parser_maps_all_lifecycle_menu_ids() {
        assert_eq!(
            parse_tray_action(MENU_SHOW_COCKPIT),
            Some(TrayAction::ShowCockpit)
        );
        assert_eq!(
            parse_tray_action(MENU_TOGGLE_KEEP_ALIVE),
            Some(TrayAction::ToggleKeepAlive)
        );
        assert_eq!(
            parse_tray_action(MENU_QUIT_COMPLETELY),
            Some(TrayAction::QuitCompletely)
        );
        assert_eq!(
            parse_tray_action(MENU_QUICK_ACCESS),
            Some(TrayAction::QuickAccess)
        );
        assert_eq!(parse_tray_action("unknown_item"), None);
    }
}
