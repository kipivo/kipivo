//! The trusted main window is the sole browser controller. External sites run
//! outside Tauri, without the desktop's IPC bridge, account tokens or profiles.
use crate::{sidecar::DaemonSidecarManager, uds_bridge::proxy_rpc_over_uds};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

const HELPER: &str = concat!(
    include_str!("../scripts/bot-browser.mjs"),
    "\nawait serve();"
);
const ERROR: &str = "Browser operation denied or unavailable";
static EPOCH: AtomicU64 = AtomicU64::new(0);
static BROWSERS: LazyLock<Mutex<HashMap<PathBuf, Browser>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrowserRequest {
    user_id: String,
    bot_id: String,
    action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selector: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    approval_digest: Option<String>,
}

fn authorize(request: &BrowserRequest, state: &str) -> Result<(), String> {
    let body = json!({
        "userId": request.user_id,
        "botId": request.bot_id,
        "action": request.action,
    });
    let response = proxy_rpc_over_uds(
        "POST",
        "/v1/bot-browser/authorize",
        HashMap::from([("content-type".into(), "application/json".into())]),
        Some(STANDARD.encode(body.to_string())),
        Some(state),
    )?;
    let verdict = STANDARD.decode(response.body_base64).map_err(|_| ERROR)?;
    if response.status != 200
        || !serde_json::from_slice::<Value>(&verdict).is_ok_and(|v| v["ok"] == true)
    {
        return Err(ERROR.into());
    }
    Ok(())
}

fn profile(state: &Path, bot_id: &str) -> Result<PathBuf, String> {
    if bot_id.is_empty()
        || bot_id.len() > 128
        || !bot_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
    {
        return Err(ERROR.into());
    }
    let parent = state.join("bot-browsers");
    if parent.is_symlink() {
        return Err(ERROR.into());
    }
    let hash = Sha256::digest(bot_id.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let profile = parent.join(hash);
    if profile.is_symlink() {
        return Err(ERROR.into());
    }
    Ok(profile)
}

struct Browser {
    child: Child,
    output: BufReader<ChildStdout>,
}

impl Browser {
    fn start(path: &Path) -> Result<Self, String> {
        let node = std::env::var_os("KIPIVO_NODE_BIN")
            .or_else(|| {
                std::env::current_exe()
                    .ok()?
                    .parent()
                    .map(|parent| parent.join(if cfg!(windows) { "node.exe" } else { "node" }))
                    .filter(|path| path.is_file())
                    .map(PathBuf::into_os_string)
            })
            .unwrap_or_else(|| "node".into());
        let mut command = Command::new(node);
        command.env_clear();
        for name in [
            "PATH",
            "HOME",
            "USERPROFILE",
            "TEMP",
            "TMP",
            "TMPDIR",
            "SystemRoot",
            "LOCALAPPDATA",
            "APPDATA",
            "DISPLAY",
            "WAYLAND_DISPLAY",
            "XDG_RUNTIME_DIR",
            "LANG",
            "KIPIVO_CHROMIUM_BIN",
        ] {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        let mut child = command
            .args(["--input-type=module", "-e", HELPER])
            .arg(path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| ERROR)?;
        let output = BufReader::new(child.stdout.take().ok_or(ERROR)?);
        Ok(Self { child, output })
    }

    fn execute(&mut self, request: &BrowserRequest) -> Result<Value, String> {
        let input = self.child.stdin.as_mut().ok_or(ERROR)?;
        writeln!(
            input,
            "{}",
            serde_json::to_string(request).map_err(|_| ERROR)?
        )
        .map_err(|_| ERROR)?;
        let mut line = String::new();
        self.output.read_line(&mut line).map_err(|_| ERROR)?;
        let result = serde_json::from_str::<Value>(&line).map_err(|_| ERROR)?;
        if result.get("error").is_some() {
            return Err(ERROR.into());
        }
        Ok(result)
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        for _ in 0..60 {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[tauri::command]
pub fn kipivo_close_bot_browsers() {
    EPOCH.fetch_add(1, Ordering::AcqRel);
    if let Ok(mut helpers) = BROWSERS.lock() {
        helpers.clear();
    }
}

#[tauri::command]
pub async fn kipivo_bot_browser(
    manager: tauri::State<'_, DaemonSidecarManager>,
    request: BrowserRequest,
) -> Result<Value, String> {
    let epoch = EPOCH.load(Ordering::Acquire);
    let state = manager.authorize_user(&request.user_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = profile(Path::new(&state), &request.bot_id)?;
        let mut helpers = BROWSERS.lock().map_err(|_| ERROR)?;
        if epoch != EPOCH.load(Ordering::Acquire) {
            return Err(ERROR.into());
        }
        if authorize(&request, &state).is_err() || epoch != EPOCH.load(Ordering::Acquire) {
            helpers.remove(&path);
            return Err(ERROR.into());
        }
        if !helpers.contains_key(&path) {
            if helpers.len() >= 8 {
                return Err(ERROR.into());
            }
            helpers.insert(path.clone(), Browser::start(&path)?);
        }
        let browser = helpers.get_mut(&path).ok_or(ERROR)?;
        let result = browser.execute(&request);
        if epoch != EPOCH.load(Ordering::Acquire) {
            return Err(ERROR.into());
        }
        if browser.child.try_wait().ok().flatten().is_some()
            || result.as_ref().is_ok_and(|v| v["closed"] == true)
        {
            helpers.remove(&path);
        }
        result
    })
    .await
    .map_err(|_| ERROR.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_helper_requires_confirmation_before_starting_chromium() {
        let mut browser = Browser::start(Path::new("test-profile")).unwrap();
        let request: BrowserRequest = serde_json::from_value(json!({
            "userId":"a", "botId":"bot_a", "action":"open","url":"https://example.org/"
        }))
        .unwrap();
        let response = browser.execute(&request).unwrap();
        assert_eq!(response["preview"]["url"], "https://example.org/");
        assert_eq!(response["preview"]["digest"].as_str().unwrap().len(), 64);
    }

    #[test]
    fn profiles_are_scoped_and_never_accept_path_fragments() {
        let a = Path::new("/state/users/a");
        let b = Path::new("/state/users/b");
        assert_ne!(profile(a, "bot_1").unwrap(), profile(b, "bot_1").unwrap());
        assert_ne!(profile(a, "bot_1").unwrap(), profile(a, "bot_2").unwrap());
        for bad in ["", "..", "a/b", "../bot", "a\\b"] {
            assert!(profile(a, bad).is_err());
        }
    }
}
