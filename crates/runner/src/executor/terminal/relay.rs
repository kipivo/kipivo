use super::{TerminalAgent, focus::remember_terminal};
use crate::{
    api_url,
    state::{Home, atomic_write},
    wire::valid_id,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    io::Read,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const ROOT: &str = "/api/runner/terminal-hooks";
const WAIT_MS: u64 = 24_000;

fn unix_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

struct Relay {
    origin: url::Url,
    client: reqwest::Client,
    token: String,
}

impl Relay {
    fn open(home: &Home) -> Result<Self> {
        ensure!(
            home.credentials_mode()? == Some(0o600),
            "private runner credentials required"
        );
        let credentials = home.credentials()?.context("missing runner credentials")?;
        Ok(Self {
            origin: api_url(&credentials.api_url)?,
            client: reqwest::Client::builder()
                .timeout(Duration::from_millis(650))
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            token: credentials.runner_token,
        })
    }

    async fn send(&self, suffix: &str, body: &Value) -> Result<reqwest::Response, reqwest::Error> {
        let mut url = self.origin.clone();
        url.set_path(&format!("{ROOT}{suffix}"));
        self.client
            .post(url)
            .bearer_auth(&self.token)
            .json(body)
            .send()
            .await
    }

    async fn post(&self, suffix: &str, body: &Value) -> Option<Value> {
        self.send(suffix, body)
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .json()
            .await
            .ok()
    }
}

pub fn away_enabled(home: &Home) -> bool {
    fs::read(home.0.join("away")).is_ok_and(|value| value == b"on\n")
}

pub async fn set_away(home: &Home, enabled: bool) -> Result<()> {
    let path = home.0.join("away.lock");
    let _lock = tokio::task::spawn_blocking(move || -> Result<_> {
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        file.lock()?;
        Ok(file)
    })
    .await??;
    if !enabled {
        atomic_write(&home.0.join("away"), b"off\n")?;
    }
    Relay::open(home)?
        .post("/away", &json!({"enabled":enabled}))
        .await
        .context("Away sync unavailable")?;
    if enabled {
        atomic_write(&home.0.join("away"), b"on\n")?;
    }
    Ok(())
}

fn scope(home: &Home, cwd: &Value) -> Option<String> {
    let cwd = Path::new(cwd.as_str()?).canonicalize().ok()?;
    home.bindings()
        .ok()?
        .into_iter()
        .filter(|(_, binding)| {
            binding
                .local_path
                .canonicalize()
                .is_ok_and(|root| root.is_absolute() && cwd.starts_with(root))
        })
        .max_by_key(|(_, binding)| binding.local_path.components().count())
        .map(|(id, _)| id)
}

fn app_label() -> Option<&'static str> {
    match std::env::var("TERM_PROGRAM").ok().as_deref() {
        Some("ghostty") => Some("ghostty"),
        Some("iTerm.app") => Some("iterm"),
        Some("Apple_Terminal") => Some("terminal"),
        _ => None,
    }
}

fn interactive(agent: TerminalAgent) -> bool {
    if fs::File::open("/dev/tty").is_err() {
        return false;
    }
    let mut parent = rustix::process::getppid().map_or(0, |pid| pid.as_raw_pid());
    for _ in 0..12 {
        if parent <= 1 {
            break;
        }
        let Ok(output) = std::process::Command::new("/bin/ps")
            .args(["-p", &parent.to_string(), "-o", "ppid=", "-o", "command="])
            .output()
        else {
            break;
        };
        let line = String::from_utf8_lossy(&output.stdout);
        let mut parts = line.split_whitespace();
        parent = parts
            .next()
            .and_then(|pid| pid.parse().ok())
            .unwrap_or_default();
        let args = parts.collect::<Vec<_>>();
        if args.iter().any(|part| {
            Path::new(part)
                .file_name()
                .is_some_and(|name| name == agent.label())
        }) {
            return interactive_args(&args);
        }
    }
    false
}

fn interactive_args(args: &[&str]) -> bool {
    !args.iter().any(|part| {
        matches!(
            *part,
            "-p" | "--print" | "--headless" | "exec" | "--non-interactive"
        ) || part.starts_with("--print=")
    })
}

fn safe_tool(tool: &str) -> bool {
    !tool.is_empty()
        && tool.len() <= 80
        && !tool.contains("kr_")
        && tool
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.' | b':'))
}

fn request(
    home: &Home,
    agent: TerminalAgent,
    input: &Value,
    deadline: u64,
    concurrent: bool,
    token: &str,
) -> Option<Value> {
    if concurrent {
        if input["interactive"] != true {
            return None;
        }
    } else if input["hook_event_name"] != "PermissionRequest" {
        return None;
    }
    let name = input["tool_name"]
        .as_str()
        .filter(|tool| safe_tool(tool) && !private_text(tool, token))?;
    let mut meta = json!({"agent":agent.label()});
    if let Some(app) = app_label() {
        meta["terminalApp"] = json!(app);
    }
    if let Some(project) = scope(home, &input["cwd"]) {
        meta["projectId"] = json!(project);
    }
    let request_id = if concurrent {
        input["request_id"]
            .as_str()
            .filter(|id| valid_id(id))?
            .into()
    } else {
        uuid::Uuid::now_v7().to_string()
    };
    let mut request = json!({
        "requestId": request_id, "expiresAtMs": deadline, "concurrent": concurrent,
        "meta": meta, "kind": if name == "Bash" { "shell_command" } else { "external_action" }, "tool": name,
    });
    if concurrent {
        match input["kind"].as_str() {
            Some("agent_question") => {
                request["kind"] = json!("agent_question");
                request["questions"] = Value::Array(
                    input["questions"]
                        .as_array()?
                        .iter()
                        .take(8)
                        .map(|item| question(item, token))
                        .collect::<Option<Vec<_>>>()?,
                );
            }
            Some("plan_review") => {
                request["kind"] = json!("plan_review");
                request["planMarkdown"] =
                    json!(share_text(input["plan_markdown"].as_str()?, token, 8_000));
            }
            Some("external_action" | "shell_command") | None => {}
            _ => return None,
        }
    }
    // Input/response blobs are never forwarded. Editing requests require full review.

    if matches!(name, "Edit" | "Write" | "apply_patch" | "MultiEdit") {
        if let Some(file) = input["tool_input"]["file_path"]
            .as_str()
            .and_then(|path| Path::new(path).file_name())
            .and_then(|name| name.to_str())
            .filter(|name| safe_tool(name) && !private_text(name, token))
        {
            request["patchPreview"] = json!(format!("--- a/{file}\n+++ b/{file}"));
        } else {
            request["patchPreview"] = json!("");
        }
        request["patchTruncated"] = json!(true);
    }
    Some(request)
}

fn private_text(text: &str, token: &str) -> bool {
    crate::terminal_log::looks_sensitive(text, Some(token))
        || text.contains("://")
        || text.to_ascii_lowercase().contains("bearer ")
        || text.split_ascii_whitespace().any(|word| {
            word.split_once('=').is_some_and(|(name, _)| {
                name.contains('_')
                    && name
                        .bytes()
                        .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
            })
        })
        || text
            .as_bytes()
            .windows(2)
            .any(|pair| pair[1] == b'/' && matches!(pair[0], b'(' | b'[' | b'=' | b'"' | b'\''))
        || text.split_ascii_whitespace().any(|value| {
            let value =
                value.trim_matches(|c: char| matches!(c, '(' | ')' | '[' | ']' | '\'' | '"' | '`'));
            value.starts_with('/')
                || value.starts_with("~/")
                || value.contains(":\\")
                || (value.len() >= 24
                    && value.bytes().all(|c| {
                        c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.' | b'=')
                    }))
        })
}

fn share_text(value: &str, token: &str, limit: usize) -> String {
    let mut text = String::new();
    for line in value.lines() {
        if private_text(line, token) {
            text.push_str("[redacted]");
        } else {
            text.extend(line.chars().filter(|ch| !ch.is_control()).take(limit));
        }
        text.push('\n');
        if text.len() >= limit {
            break;
        }
    }
    text.trim().chars().take(limit).collect()
}

fn option_id(input: &Value) -> Option<&str> {
    input.as_str().filter(|value| {
        !value.is_empty()
            && value.len() <= 80
            && value
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    })
}

fn question(input: &Value, token: &str) -> Option<Value> {
    let key = option_id(&input["id"]).filter(|key| !private_text(key, token))?;
    let title = share_text(input["prompt"].as_str()?, token, 2_000);
    let options = input["options"]
        .as_array()?
        .iter()
        .take(16)
        .map(|item| {
            let id = option_id(&item["id"]).filter(|key| !private_text(key, token))?;
            let label = share_text(item["label"].as_str()?, token, 160);
            Some(json!({"id":id, "label":label}))
        })
        .collect::<Option<Vec<_>>>()?;
    Some(json!({"id":key, "prompt":title, "options":options,
        "multiSelect":input["multiSelect"].as_bool().unwrap_or(false),
        "allowCustom":input["allowCustom"].as_bool().unwrap_or(false)}))
}

pub async fn relay_hook(
    home: &Home,
    agent: TerminalAgent,
    host: bool,
    resolved: Option<&str>,
) -> Option<Value> {
    if agent == TerminalAgent::Antigravity || !away_enabled(home) {
        return None;
    }
    let relay = Relay::open(home).ok()?;
    if let Some(id) = resolved {
        if host && valid_id(id) {
            return relay
                .post(
                    &format!("/{id}/close"),
                    &json!({"reason":"resolved_locally"}),
                )
                .await;
        }
        return None;
    }
    if !host && !interactive(agent) {
        return None;
    }
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(64 * 1024 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 64 * 1024 {
        return None;
    }
    let input = serde_json::from_slice::<Value>(&bytes).ok()?;
    let deadline = unix_millis() + WAIT_MS;
    let payload = request(home, agent, &input, deadline, host, &relay.token)?;
    let request_id = payload["requestId"].as_str()?;
    let path = format!("/{request_id}");
    let created = match relay.send("", &payload).await {
        Ok(response) if response.status().is_client_error() => return None,
        Ok(response) => response.json::<Value>().await.ok(),
        Err(error) if error.is_connect() => return None,
        Err(_) => None,
    };
    if let Some(response) = created {
        if response["accepted"] != true {
            return None;
        }
        if let Some(id) = response["approvalId"].as_str().filter(|id| valid_id(id))
            && let Some(app) = app_label()
        {
            let folder = home.0.join("terminal-sessions");
            if cfg!(target_os = "macos") {
                remember_terminal(&folder, id, app);
            }
        }
        let claim = format!("{path}/claim");
        while unix_millis() + 700 < deadline && away_enabled(home) {
            match relay.post(&claim, &json!({})).await {
                Some(response) if response["state"] == "decided" => {
                    // The claim was bound to the live request lease.
                    if host {
                        return Some(response);
                    }
                    let behavior = match response["decision"].as_str()? {
                        "approve" => "allow",
                        "reject" => "deny",
                        _ => return None,
                    };
                    return Some(json!({"hookSpecificOutput":{
                        "hookEventName":"PermissionRequest","decision":{"behavior": behavior}
                    }}));
                }
                Some(response) if response["state"] == "closed" => return None,
                None => break,
                _ => tokio::time::sleep(Duration::from_millis(450)).await,
            }
        }
    }
    if relay
        .post(&format!("{path}/close"), &json!({"reason":"fallback"}))
        .await
        .is_none()
    {
        // A lost response may have registered a card. The same fixed lease fences late approval.
        tokio::time::sleep(Duration::from_millis(
            deadline.saturating_sub(unix_millis()).min(WAIT_MS),
        ))
        .await;
    }
    None
}

#[cfg(test)]
#[path = "relay_tests.rs"]
mod tests;
