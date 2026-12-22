#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

rust_i18n::i18n!("locales", fallback = "en");

mod account;
#[cfg(test)]
mod architecture;
mod chat;
#[cfg(test)]
mod ipc;
mod locale;
mod private_fs;
mod terminal;
mod webview;

use tauri::{Manager, RunEvent, Runtime, WindowEvent, webview::PageLoadEvent};

// One registration list for the real and mock handlers, with a separate export per module.
macro_rules! desktop_commands {
    ($runtime:ident; $( $group:ident { $( $name:ident $(::<$ty:ident>)? ),+ $(,)? } )+) => {
        fn commands<$runtime: Runtime>() -> tauri_specta::Builder<$runtime> {
            tauri_specta::Builder::new().commands(tauri_specta::collect_commands![
                $($( $group::$name $(::<$ty>)?, )+)+
            ])
        }

        #[cfg(test)]
        fn binding_groups<$runtime: Runtime>() -> impl IntoIterator<Item = (&'static str, tauri_specta::Builder<$runtime>)> {
            [$((
                stringify!($group),
                tauri_specta::Builder::new().commands(tauri_specta::collect_commands![
                    $( $group::$name $(::<$ty>)?, )+
                ]),
            )),+]
        }
    }
}

desktop_commands! {
    R;
    account { load_token, save_token, confirm_token_save, delete_token }
    chat {
        new_chat, device_preferences::<R>, model_preference::<R>, provider_settings::<R>, model_catalog::<R>, choose_folder::<R>, request_chat_access::<R>, start_agent::<R>, write_agent, stop_reply,
        selected_project, reopen_project, inspect_project, approve_patch::<R>, load_library, save_library, background_tasks
    }
    webview { open_settings::<R>, control_settings::<R> }
    terminal { open_terminal::<R>, read_terminal::<R>, write_terminal::<R>, resize_terminal::<R>, close_terminal::<R> }
}

// A settings webview is never an account, terminal, or agent client.
fn handler<R: Runtime>() -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    let commands = commands::<R>();
    move |invoke: tauri::ipc::Invoke<R>| {
        let label = invoke.message.webview_ref().label();
        if label == "main"
            || (label == "settings" && invoke.message.command() == "control_settings")
        {
            commands.invoke_handler()(invoke)
        } else {
            invoke.resolver.reject("ACCESS_REQUIRED");
            true
        }
    }
}

fn profile_directory(
    identifier: &str,
    home: Option<std::path::PathBuf>,
) -> Option<std::path::PathBuf> {
    // Packaged Dev builds use release optimization too. The identifier selects the profile.
    let root = if identifier.ends_with(".dev") {
        ".kipivo-dev"
    } else {
        ".kipivo"
    };
    home.filter(|path| path.is_absolute())
        .map(|home| home.join(root))
}

fn main() -> std::io::Result<()> {
    let flag = std::env::args_os().nth(1);
    if flag.as_deref() == Some(std::ffi::OsStr::new("--node-license")) {
        use std::io::Write;
        #[cfg(bundled_node)]
        let notice = include_bytes!(env!("KIPIVO_NODE_LICENSE"));
        #[cfg(not(bundled_node))]
        let notice = b"This build uses an external Node.js runtime.\n";
        return std::io::stdout().lock().write_all(notice);
    }
    #[cfg(bundled_node)]
    if flag.as_deref() == Some(std::ffi::OsStr::new("--third-party-notices")) {
        use std::io::Write;
        let mut out = std::io::stdout().lock();
        out.write_all(include_bytes!(env!("KIPIVO_NODE_LICENSE")))?;
        out.write_all(b"\n\n")?;
        return out.write_all(include_bytes!(env!("KIPIVO_TOOL_NOTICES")));
    }

    let mut context = tauri::generate_context!();
    let origin = webview::configure(context.config_mut(), option_env!("KIPIVO_WEB_URL"));
    tauri::Builder::default()
        .append_invoke_initialization_script(format!(
            "Object.defineProperty(window, '__KIPIVO_WEB_ORIGIN__', {{value: {}}});Object.defineProperty(window, '__KIPIVO_EXTERNAL_AGENT__', {{value: {}}});",
            serde_json::json!(origin), kipivo_agent::external_configured()
        ))
        .manage(terminal::Terminals::default())
        .setup(move |app| {
            app.manage(chat::Chat::new(profile_directory(&app.config().identifier, app.path().home_dir().ok())));
            app.manage(chat::Library(app.path().app_local_data_dir().ok()));
            app.manage(account::Credentials::new(
                &app.config().identifier,
                origin.clone(),
                app.path().home_dir().ok(),
            ));
            if let Some(origin) = origin {
                app.add_capability(webview::verification_capability(&origin))?;
            }
            Ok(())
        })
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .on_page_load(|webview, page| {
            if webview.label() == "main" && matches!(page.event(), PageLoadEvent::Started) {
                webview::destroy_settings(webview.app_handle());
                webview.state::<chat::Chat>().page_started();
                webview.state::<terminal::Terminals>().reset();
            }
        })
        .on_window_event(|window, event| {
            if window.label() != "main" { return; }
            if let WindowEvent::CloseRequested { api, .. } = event {
                chat::close(window, api);
            } else if matches!(event, WindowEvent::Destroyed) {
                webview::destroy_settings(window.app_handle());
                window.state::<terminal::Terminals>().reset();
            }
        })
        .invoke_handler(handler())
        .build(context)
        .expect("failed to build Kipivo")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit) {
                app.state::<terminal::Terminals>().reset();
            }
        });
    Ok(())
}
