//! Manual browsing only. No page inspection, credential injection or automation bridge.
use tauri::{AppHandle, Manager};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrowserAction {
    Open,
    Focus,
    Pause,
    Clear,
}

#[tauri::command]
pub fn kipivo_close_bot_browsers(app: AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with("bot-browser-") {
            let _ = window.destroy();
        }
    }
}

#[cfg(any(target_os = "macos", windows))]
fn profile_id(account: &str, bot: &str) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    hash.update(b"kipivo.desktop.bot.browser.v1");
    hash.update((account.len() as u64).to_be_bytes());
    hash.update(account.as_bytes());
    hash.update(bot.as_bytes());
    let mut id = [0; 16];
    id.copy_from_slice(&hash.finalize()[..16]);
    id
}

#[cfg(any(target_os = "macos", windows, test))]
fn allowed(url: &tauri::Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.domain().is_some_and(|domain| {
            let domain = domain.trim_end_matches('.');
            domain.contains('.') && !domain.ends_with(".localhost") && !domain.ends_with(".local")
        })
}

// Fail closed on platforms where a native WebView profile cannot be selected.
#[cfg(not(any(target_os = "macos", windows)))]
#[tauri::command]
pub async fn kipivo_bot_browser(
    user_id: String,
    bot_id: String,
    action: BrowserAction,
    url: Option<String>,
) -> Result<(), String> {
    let _ = (user_id, bot_id, action, url);
    Err("Isolated browser profiles unavailable".into())
}

#[cfg(any(target_os = "macos", windows))]
#[tauri::command]
pub async fn kipivo_bot_browser(
    app: AppHandle,
    user_id: String,
    bot_id: String,
    action: BrowserAction,
    url: Option<String>,
) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder, webview::NewWindowResponse};
    #[cfg(target_os = "macos")]
    if !objc2::available!(macos = 14.0) {
        return Err("Browser profiles require macOS 14+".into());
    }
    if user_id.is_empty() || bot_id.is_empty() {
        return Err("Missing browser owner".into());
    }
    let id = profile_id(&user_id, &bot_id);
    let label = format!("bot-browser-{:032x}", u128::from_be_bytes(id));
    let existing = app.get_webview_window(&label);
    let unavailable = "Browser unavailable";
    match action {
        BrowserAction::Clear => {
            if existing.is_some() {
                return Err("Close browser before clearing".into());
            }
            app.remove_profile(id).await.map_err(|_| unavailable)?;
        }
        BrowserAction::Pause => {
            if let Some(window) = existing {
                window.destroy().map_err(|_| unavailable)?;
            }
        }
        BrowserAction::Focus => {
            let window = existing.ok_or(unavailable)?;
            window.unminimize().map_err(|_| unavailable)?;
            window.set_focus().map_err(|_| unavailable)?;
        }
        BrowserAction::Open => {
            let url = url
                .and_then(|s| tauri::Url::parse(&s).ok())
                .filter(allowed)
                .ok_or("HTTPS URL required")?;
            let window = if let Some(window) = existing {
                window.navigate(url).map_err(|_| unavailable)?;
                window
            } else {
                WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
                    .profile_identifier(id)
                    .title("Kipivo Browser")
                    .inner_size(1050.0, 740.0)
                    .on_navigation(allowed)
                    .on_new_window(|_, _| NewWindowResponse::Deny)
                    .on_download(|_, _| false)
                    .build()
                    .map_err(|_| unavailable)?
            };
            window.set_focus().map_err(|_| unavailable)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_accepts_https_websites_without_credentials() {
        let valid = |raw| allowed(&tauri::Url::parse(raw).unwrap());
        assert!(valid("https://example.org/docs"));
        for url in [
            "http://example.org",
            "https://user@example.org",
            "https://tauri.localhost./",
            "https://[::1]/",
            "https://127.0.0.1",
            "file:///tmp/a",
            "tauri://localhost/index.html",
            "about:blank",
        ] {
            assert!(!valid(url));
        }
    }

    #[cfg(any(target_os = "macos", windows))]
    #[test]
    fn profiles_are_stable_and_separate_bots_and_accounts() {
        assert_eq!(profile_id("a", "bc"), profile_id("a", "bc"));
        assert_ne!(profile_id("a", "bc"), profile_id("ab", "c"));
        assert_ne!(profile_id("a", "bc"), profile_id("a", "b"));
        assert_ne!(profile_id("a", "bc"), profile_id("b", "bc"));
    }
}
