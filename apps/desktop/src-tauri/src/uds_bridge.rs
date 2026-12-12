use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonDiscovery {
    pub pid: u32,
    pub host_id: String,
    pub socket_path: String,
    pub token: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RpcBridgeResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body_base64: String,
}

/// Keep sidecar startup, discovery, subscriptions and the local vault on the same state root.
pub fn configured_state_dir() -> Result<Option<String>, String> {
    match env::var("KIPIVO_STATE_DIR") {
        Ok(raw) => validate_state_dir(&raw).map(Some),
        Err(env::VarError::NotPresent) => Ok(None),
        Err(_) => Err("KIPIVO_STATE_DIR must be valid UTF-8".into()),
    }
}

fn validate_state_dir(raw: &str) -> Result<String, String> {
    let dir = raw.trim();
    if !std::path::Path::new(dir).is_absolute() {
        return Err("KIPIVO_STATE_DIR requires an absolute path".into());
    }
    Ok(dir.to_owned())
}

pub fn read_daemon_discovery(state_dir: Option<&str>) -> Result<DaemonDiscovery, String> {
    let configured = configured_state_dir()?;
    let base = match state_dir.or(configured.as_deref()) {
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
pub fn probe_daemon_socket(discovery: &DaemonDiscovery) -> bool {
    std::os::unix::net::UnixStream::connect(&discovery.socket_path).is_ok()
}

#[cfg(windows)]
pub fn probe_daemon_socket(discovery: &DaemonDiscovery) -> bool {
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&discovery.socket_path)
        .is_ok()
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
    let stream = UnixStream::connect(&discovery.socket_path)
        .map_err(|err| format!("Failed to connect to {}: {err}", discovery.socket_path))?;

    proxy_http_over_stream(stream, method, path, headers, body_base64, &discovery.token)
}

#[cfg(windows)]
pub fn proxy_rpc_over_uds(
    method: &str,
    path: &str,
    headers: HashMap<String, String>,
    body_base64: Option<String>,
    state_dir: Option<&str>,
) -> Result<RpcBridgeResponse, String> {
    let discovery = read_daemon_discovery(state_dir)?;
    let pipe = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&discovery.socket_path)
        .map_err(|err| {
            format!(
                "Failed to connect to Windows Named Pipe {}: {err}",
                discovery.socket_path
            )
        })?;

    proxy_http_over_stream(pipe, method, path, headers, body_base64, &discovery.token)
}

fn proxy_http_over_stream<S: Read + Write>(
    mut stream: S,
    method: &str,
    path: &str,
    headers: HashMap<String, String>,
    body_base64: Option<String>,
    token: &str,
) -> Result<RpcBridgeResponse, String> {
    let body = match body_base64 {
        Some(encoded) if !encoded.is_empty() => BASE64
            .decode(encoded)
            .map_err(|err| format!("Invalid body base64: {err}"))?,
        _ => Vec::new(),
    };

    let mut raw_req = format!(
        "{method} {path} HTTP/1.1\r\nHost: kipivo.local\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n"
    );
    for (k, v) in &headers {
        let lower = k.to_ascii_lowercase();
        if lower == "host"
            || lower == "authorization"
            || lower == "connection"
            || lower == "content-length"
        {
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
        .map_err(|err| format!("Failed to write HTTP headers to IPC stream: {err}"))?;
    if !body.is_empty() {
        stream
            .write_all(&body)
            .map_err(|err| format!("Failed to write HTTP body to IPC stream: {err}"))?;
    }
    stream
        .flush()
        .map_err(|err| format!("Failed to flush IPC request: {err}"))?;

    let mut raw_res = Vec::new();
    stream
        .read_to_end(&mut raw_res)
        .map_err(|err| format!("Failed to read HTTP response from IPC stream: {err}"))?;

    parse_http_response(&raw_res)
}

fn parse_http_response(raw: &[u8]) -> Result<RpcBridgeResponse, String> {
    let sep = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "Malformed HTTP response from daemon IPC".to_string())?;
    let head =
        std::str::from_utf8(&raw[..sep]).map_err(|err| format!("Non-UTF8 HTTP headers: {err}"))?;
    let raw_body = &raw[sep + 4..];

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

    let is_chunked = headers
        .get("transfer-encoding")
        .map(|v| v.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false);

    let decoded_body = if is_chunked {
        decode_chunked_body(raw_body)?
    } else {
        raw_body.to_vec()
    };

    Ok(RpcBridgeResponse {
        status,
        headers,
        body_base64: BASE64.encode(&decoded_body),
    })
}

fn decode_chunked_body(mut input: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    loop {
        let crlf = input
            .windows(2)
            .position(|w| w == b"\r\n")
            .ok_or_else(|| "Malformed chunked response: missing chunk size CRLF".to_string())?;
        let size_line = std::str::from_utf8(&input[..crlf])
            .map_err(|err| format!("Invalid UTF-8 chunk size: {err}"))?;
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(hex_part, 16)
            .map_err(|err| format!("Invalid chunk hex size '{hex_part}': {err}"))?;
        input = &input[crlf + 2..];
        if chunk_len == 0 {
            break;
        }
        if input.len() < chunk_len + 2 {
            return Err("Truncated chunked HTTP response body".to_string());
        }
        out.extend_from_slice(&input[..chunk_len]);
        input = &input[chunk_len + 2..];
    }
    Ok(out)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;
    use std::thread;

    #[test]
    fn unix_uds_bridge_handles_auth_injection_and_chunked_responses() {
        let tmp = env::temp_dir().join(format!("kipivo-uds-test-{}", std::process::id()));
        let run_dir = tmp.join("run");
        fs::create_dir_all(&run_dir).expect("create run dir");
        let sock_path = run_dir.join("core.sock");
        let _ = fs::remove_file(&sock_path);

        let listener = UnixListener::bind(&sock_path).expect("bind unix socket");
        let discovery_json = serde_json::json!({
            "pid": std::process::id(),
            "hostId": "host_test",
            "socketPath": sock_path.to_string_lossy(),
            "token": "secret-token-42",
            "version": "0.0.1-canary.0"
        });
        fs::write(run_dir.join("core.json"), discovery_json.to_string()).expect("write core.json");

        let server_thread = thread::spawn(move || {
            let (mut conn, _) = listener.accept().expect("accept client");
            let mut req_buf = [0u8; 4096];
            let n = conn.read(&mut req_buf).expect("read req");
            let req_text = String::from_utf8_lossy(&req_buf[..n]).to_string();
            assert!(req_text.contains("Authorization: Bearer secret-token-42"));
            assert!(!req_text.contains("forged-token"));

            let payload = r#"{"status":"ok"}"#;
            let chunked = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{}\r\n0\r\n\r\n",
                payload.len(),
                payload
            );
            conn.write_all(chunked.as_bytes()).expect("write response");
            conn.flush().expect("flush");
        });

        let mut headers = HashMap::new();
        headers.insert(
            "Authorization".to_string(),
            "Bearer forged-token".to_string(),
        );
        headers.insert("Content-Type".to_string(), "application/json".to_string());

        let res = proxy_rpc_over_uds(
            "POST",
            "/rpc/health",
            headers,
            Some(BASE64.encode(b"{}")),
            Some(tmp.to_string_lossy().as_ref()),
        )
        .expect("proxy over uds");

        server_thread.join().expect("server thread");
        let _ = fs::remove_dir_all(&tmp);

        assert_eq!(res.status, 200);
        let decoded = BASE64.decode(&res.body_base64).expect("decode body");
        assert_eq!(
            String::from_utf8(decoded).expect("utf8"),
            r#"{"status":"ok"}"#
        );
    }
}

#[cfg(test)]
mod state_root_tests {
    use super::*;
    #[test]
    fn relative_state_roots_never_fall_back_to_default_data() {
        for dir in ["", "   ", "../test", "relative"] {
            assert!(validate_state_dir(dir).is_err());
        }
        let path = env::temp_dir();
        let dir = path.to_str().unwrap();
        assert_eq!(validate_state_dir(&format!("  {dir}  ")).unwrap(), dir);
    }
}
