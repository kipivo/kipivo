mod auth;
#[cfg(unix)]
mod daemon;
#[cfg(windows)]
#[path = "remote_runner.rs"]
mod daemon;
mod diagnostics;
mod dispatch;
mod keychain;
#[cfg(unix)]
mod repository;
#[cfg(unix)]
mod terminal;
mod updater;

#[cfg(unix)]
use std::time::Duration;
use tauri::{
    AppHandle, Manager, WindowEvent,
    image::Image,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::ShortcutState;

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn accept_links(app: &AppHandle, urls: Vec<url::Url>) {
    for url in urls {
        if dispatch::accept(app, &url) {
            continue;
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move { auth::complete_sign_in(&app, url).await });
    }
}

fn main() -> anyhow::Result<()> {
    #[cfg(unix)]
    if std::env::args().nth(1).as_deref() == Some("--kipivo-daemon") {
        return daemon::run();
    }

    let builder = tauri::Builder::default();
    #[cfg(unix)]
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(repository::LinkDialog::default());

    builder
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, event| {
                    if event.state() == ShortcutState::Pressed {
                        dispatch::show(app);
                    }
                })
                .build(),
        )
        .manage(daemon::Provision::default())
        .invoke_handler(tauri::generate_handler![
            auth::desktop_session,
            auth::desktop_set_api_url,
            auth::start_sign_in,
            auth::desktop_open_browser_security,
            auth::desktop_open_billing_url,
            diagnostics::desktop_diagnostics,
            dispatch::desktop_open_dispatch,
            dispatch::desktop_close_dispatch,
            dispatch::desktop_take_dispatch_draft,
            dispatch::desktop_dispatch_shortcut,
            dispatch::desktop_tray_reviews,
            #[cfg(target_os = "macos")]
            dispatch::desktop_capture_screenshot,
            auth::desktop_sign_out,
            updater::desktop_available_update,
            updater::desktop_install_update,
            daemon::ensure_runner,
            #[cfg(unix)]
            repository::desktop_bind_local_repository,
            #[cfg(unix)]
            repository::desktop_open_worktree,
            #[cfg(unix)]
            repository::desktop_scan_local_repositories,
            #[cfg(unix)]
            repository::desktop_bind_scanned_repositories,
            #[cfg(unix)]
            terminal::desktop_away,
            #[cfg(unix)]
            terminal::desktop_focus_terminal,
            #[cfg(unix)]
            terminal::desktop_notify_terminal_approval,
        ])
        .setup(|app| {
            #[cfg(target_os = "linux")]
            app.deep_link().register_all()?;
            let config = app.path().app_config_dir()?;
            let auth = auth::DesktopAuth::new(config.clone())?;
            app.manage(diagnostics::Diagnostics::install(config.clone()));
            let origin = auth.origin.origin().ascii_serialization();
            app.manage(auth);
            app.add_capability(
                tauri::ipc::CapabilityBuilder::new("control-plane-http")
                    .window("main")
                    .window(dispatch::WINDOW)
                    .permission_scoped(
                        "http:default",
                        vec![
                            serde_json::json!({"url": format!("{origin}/rpc/**")}),
                            serde_json::json!({"url": format!("{origin}/sse")}),
                            serde_json::json!({"url": format!("{origin}/api/files/**")}),
                            serde_json::json!({"url": format!("{origin}/api/workspaces/*/usage.csv")}),
                            serde_json::json!({"url": format!("{origin}/api/diagnostics")}),
                        ],
                        Vec::new(),
                    ),
            )?;
            let handle = app.handle().clone();
            app.deep_link()
                .on_open_url(move |event| accept_links(&handle, event.urls()));
            let initial_status = if cfg!(unix) {
                "Runner: stopped"
            } else {
                "Remote runners"
            };
            let status = MenuItem::with_id(app, "status", initial_status, false, None::<&str>)?;
            let open = MenuItem::with_id(app, "open", "Open Kipivo", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Kipivo", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&status, &open, &quit])?;
            #[cfg(unix)]
            let away = {
                let away = tauri::menu::CheckMenuItem::with_id(
                    app,
                    "away",
                    "Away",
                    true,
                    false,
                    None::<&str>,
                )?;
                menu.insert(&away, 1)?;
                away
            };
            dispatch::Dispatch::install(app.handle(), config, menu.clone())?;
            if let Some(urls) = app.deep_link().get_current()? {
                accept_links(app.handle(), urls);
            }
            TrayIconBuilder::new()
                .icon(Image::from_bytes(include_bytes!("../icons/icon.png"))?)
                .icon_as_template(true)
                .tooltip("Kipivo")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show(app),
                    #[cfg(unix)]
                    "away" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let auth = app.state::<auth::DesktopAuth>();
                            let enabled = kipivo_runner::Home::discover()
                                .is_ok_and(|home| !kipivo_runner::away_enabled(&home));
                            let _ = terminal::toggle(&auth, Some(enabled)).await;
                            let _ = tauri::Emitter::emit(&app, "desktop-away-changed", ());
                        });
                    }
                    "quit" => app.exit(0),
                    id if id.starts_with("review:") => dispatch::open_review(app, id),
                    _ => {}
                })
                .build(app)?;
            #[cfg(unix)]
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let home = kipivo_runner::Home::discover();
                    let mut previous = "";
                    loop {
                        let label = match home
                            .as_ref()
                            .ok()
                            .and_then(|home| home.daemon_running().ok())
                        {
                            Some(true) => "Runner: running",
                            Some(false) => "Runner: stopped",
                            None => "Runner: unavailable",
                        };
                        if label != previous {
                            let _ = status.set_text(label);
                            previous = label;
                        }
                        let enabled = home.as_ref().is_ok_and(kipivo_runner::away_enabled);
                        if away.is_checked().ok() != Some(enabled) {
                            let _ = away.set_checked(enabled);
                            let _ = tauri::Emitter::emit(&handle, "desktop-away-changed", ());
                        }
                        std::thread::sleep(Duration::from_secs(2));
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())?;
    Ok(())
}
