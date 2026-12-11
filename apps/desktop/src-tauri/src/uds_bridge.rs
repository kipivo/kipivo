use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonDiscovery {
    pub pid: u32,
    pub host_id: String,
    pub socket_path: String,
    pub token: String,
    pub version: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcBridgeResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body_base64: String,
}

pub fn read_daemon_discovery(state_dir: Option<&str>) -> Result<DaemonDiscovery, String> {
    let base = match state_dir {
        Some(dir) => PathBuf::from(dir),
        None => {
            let home = env::var("HOME")
                .or_else(|_| env::var("USERPROFILE"))
                .map_err(|_| "Cannot determine user home directory".to_string())?;
            PathBuf::from(home).join(".kipivo")
        }
    };
    let info_path = base.join("run").join("core.json");
    let raw = fs::read_to_string(&info_path)
        .map_err(|err| format!("Daemon not running ({}): {err}", info_path.display()))?;
    serde_json::from_str(&raw).map_err(|err| format!("Invalid core.json: {err}"))
}

#[cfg(unix)]
pub fn proxy_rpc_over_uds(
    method: &str,
    path: &str,
    headers: HashMap<String, String>,
    body_base64: Option<String>,
    state_dir: Option<&str>,
) -> Result<RpcBridgeResponse, String> {
    use std::os::unix::net::UnixStream;

    let discovery = read_daemon_discovery(state_dir)?;
    let mut stream = UnixStream::connect(&discovery.socket_path)
        .map_err(|err| format!("Failed to connect to {}: {err}", discovery.socket_path))?;

    let body = match body_base64 {
        Some(encoded) if !encoded.is_empty() => BASE64
            .decode(encoded)
            .map_err(|err| format!("Invalid body base64: {err}"))?,
        _ => Vec::new(),
    };

    let mut raw_req = format!(
        "{method} {path} HTTP/1.1\r\nHost: kipivo.local\r\nAuthorization: Bearer {}\r\nConnection: close\r\n",
        discovery.token
    );
    for (k, v) in &headers {
        let lower = k.to_ascii_lowercase();
        if lower == "host" || lower == "authorization" || lower == "connection" || lower == "content-length" {
            continue;
        }
        raw_req.push_str(&format!("{k}: {v}\r\n"));
    }
    if !body.is_empty() {
        raw_req.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    raw_req.push_str("\r\n");

    stream
        .write_all(raw_req.as_bytes())
        .map_err(|err| format!("Failed to write HTTP headers to UDS: {err}"))?;
    if !body.is_empty() {
        stream
            .write_all(&body)
            .map_err(|err| format!("Failed to write HTTP body to UDS: {err}"))?;
    }
    stream
        .flush()
        .map_err(|err| format!("Failed to flush UDS request: {err}"))?;

    let mut raw_res = Vec::new();
    stream
        .read_to_end(&mut raw_res)
        .map_err(|err| format!("Failed to read HTTP response from UDS: {err}"))?;

    parse_http_response(&raw_res)
}

#[cfg(not(unix))]
pub fn proxy_rpc_over_uds(
    _method: &str,
    _path: &str,
    _headers: HashMap<String, String>,
    _body_base64: Option<String>,
    _state_dir: Option<&str>,
) -> Result<RpcBridgeResponse, String> {
    Err("Windows Named Pipe bridge will be verified in Phase 1.5 packaging PoC".to_string())
}

fn parse_http_response(raw: &[u8]) -> Result<RpcBridgeResponse, String> {
    let sep = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "Malformed HTTP response from daemon UDS".to_string())?;
    let head = std::str::from_utf8(&raw[..sep])
        .map_err(|err| format!("Non-UTF8 HTTP headers: {err}"))?;
    let body = &raw[sep + 4..];

    let mut lines = head.split("\r\n");
    let status_line = lines
        .next()
        .ok_or_else(|| "Missing HTTP status line".to_string())?;
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("Invalid HTTP status line: {status_line}"))?;

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    Ok(RpcBridgeResponse {
        status,
        headers,
        body_base64: BASE64.encode(body),
    })
}
