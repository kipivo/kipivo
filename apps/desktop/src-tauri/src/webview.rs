//! Public site configuration and native permissions for the main WebView.
use std::collections::HashMap;

use glob::Pattern;
use serde_json::json;
use tauri::{
    AppHandle, Manager, Runtime, Url, WebviewWindow, WebviewWindowBuilder,
    ipc::CapabilityBuilder,
    utils::config::{Config, CspDirectiveSources},
};

fn web_origin(value: Option<&str>, dev: bool) -> Option<String> {
    let value = value
        .filter(|value| !value.is_empty())
        .or(dev.then_some("http://127.0.0.1:3100"))?;
    let url = Url::parse(value).ok()?;
    let origin = url.origin().ascii_serialization();
    let local = dev
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    // Only canonical origins with a literal host are safe in both CSP and an opener scope.
    let literal = url
        .host_str()?
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || b".-:[]".contains(&c));
    (literal
        && (url.scheme() == "https" || local)
        && (value == origin || value == format!("{origin}/")))
    .then_some(origin)
}

pub fn configure(config: &mut Config, value: Option<&str>) -> Option<String> {
    let origin = web_origin(value, config.identifier.ends_with(".dev"))?;
    let security = &mut config.app.security;
    for policy in [&mut security.csp, &mut security.dev_csp]
        .into_iter()
        .flatten()
    {
        let mut directives: HashMap<String, CspDirectiveSources> = policy.clone().into();
        let connect = directives.entry("connect-src".into()).or_default();
        for path in ["device/code", "device/token", "get-session", "sign-out"] {
            connect.push(format!("{origin}/api/auth/{path}"));
        }
        *policy = directives.into();
    }
    for window in &mut config.app.windows {
        if window.label == "main" {
            window.user_agent = Some(concat!("Kipivo-Desktop/", env!("CARGO_PKG_VERSION")).into());
        }
    }
    Some(origin)
}

fn verification_pattern(origin: &str) -> String {
    let prefix = Pattern::escape(&format!("{origin}/device?user_code="));
    let code = "[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]".repeat(8);
    format!("{prefix}{code}")
}

pub fn verification_capability(origin: &str) -> CapabilityBuilder {
    CapabilityBuilder::new("desktop-verification")
        .window("main")
        .permission_scoped(
            "opener:allow-open-url",
            vec![json!({ "url": verification_pattern(origin) })],
            vec![],
        )
}

fn settings_title(locale: crate::chat::DialogLocale) -> &'static str {
    match locale {
        crate::chat::DialogLocale::English => "Settings",
        crate::chat::DialogLocale::Chinese => "设置",
    }
}

pub fn destroy_settings<R: Runtime>(app: &AppHandle<R>) {
    if let Some(settings) = app.get_webview_window("settings") {
        let _ = settings.destroy();
    }
}

// Creating a WebView from a synchronous command can deadlock on Windows.
#[tauri::command]
pub async fn open_settings<R: Runtime>(
    app: AppHandle<R>,
    locale: crate::chat::DialogLocale,
    channel: String,
) -> bool {
    static OPEN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    if channel.len() != 32 || !channel.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let _guard = OPEN.lock().await;
    if let Some(existing) = app.get_webview_window("settings") {
        let _ = existing.unminimize();
        return existing.show().is_ok() && existing.set_focus().is_ok();
    }
    let init =
        format!("Object.defineProperty(window, '__KIPIVO_SETTINGS__', {{value:'{channel}'}});");
    WebviewWindowBuilder::new(
        &app,
        "settings",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .initialization_script(init)
    .title(settings_title(locale))
    .inner_size(540., 455.)
    .min_inner_size(380., 320.)
    .center()
    .disable_drag_drop_handler()
    .build()
    .is_ok()
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum SettingsControl {
    Title { locale: crate::chat::DialogLocale },
    Close,
}

#[tauri::command]
pub async fn control_settings<R: Runtime>(
    window: WebviewWindow<R>,
    action: SettingsControl,
) -> bool {
    if window.label() != "settings" {
        return false;
    }
    match action {
        SettingsControl::Title { locale } => window.set_title(settings_title(locale)).is_ok(),
        SettingsControl::Close => window.close().is_ok(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_single_trusted_origin_can_be_used_in_native_permissions() {
        assert_eq!(web_origin(None, true).unwrap(), "http://127.0.0.1:3100");
        assert_eq!(web_origin(None, false), None);
        assert_eq!(web_origin(Some("http://localhost:3100"), false), None);
        assert_eq!(
            web_origin(Some("https://app.example.test/"), false).unwrap(),
            "https://app.example.test"
        );
        for invalid in [
            "http://app.example.test",
            "https://user@app.example.test",
            "https://app.example.test/device",
            "https://app.example.test/?next=elsewhere",
            "https://app.example.test/#fragment",
            "file:///tmp/device",
            "https://app.example.test/../",
            "https://*.example.test",
            "https://app.example.test;script-src",
        ] {
            assert_eq!(web_origin(Some(invalid), true), None);
        }
    }

    #[test]
    fn the_opener_only_matches_the_public_code_on_the_configured_site() {
        for origin in ["https://app.example.test", "http://[::1]:3100"] {
            let scope = Pattern::new(&verification_pattern(origin)).unwrap();
            assert!(scope.matches(&format!("{origin}/device?user_code=ABCD2345")));
            for suffix in [
                ".other.test/device?user_code=ABCD2345",
                "/deviceXuser_code=ABCD2345",
                "/device?user_code=ABCD2345&extra=true",
                "/device?user_code=ABCD2340",
                "/device?user_code=ABCD234",
                "/other?user_code=ABCD2345",
            ] {
                assert!(!scope.matches(&format!("{origin}{suffix}")));
            }
        }
    }

    #[test]
    fn missing_configuration_keeps_the_network_closed() {
        let mut config: Config = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let security = config.app.security.clone();
        assert!(configure(&mut config, None).is_none());
        assert_eq!(config.app.security, security);
        let origin = configure(&mut config, Some("https://app.example.test")).unwrap();
        for csp in [config.app.security.csp, config.app.security.dev_csp] {
            let directives: HashMap<String, CspDirectiveSources> = csp.unwrap().into();
            let connect: Vec<String> = directives["connect-src"].clone().into();
            assert_eq!(connect.iter().filter(|s| s.starts_with(&origin)).count(), 4);
            assert!(connect.contains(&format!("{origin}/api/auth/device/token")));
            assert!(connect.contains(&"ipc:".to_string()));
        }
    }
}
