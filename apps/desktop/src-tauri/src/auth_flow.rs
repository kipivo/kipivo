use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopbackAuthStart {
    pub callback_id: String,
    pub redirect_uri: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopbackAuthPoll {
    pub status: String,
    pub callback_url: Option<String>,
}

#[derive(Debug, Clone)]
enum CallbackEntry {
    Pending,
    Received(String),
    TimedOut,
}

/// Manages short-lived RFC 8252 loopback OAuth callbacks (`http://127.0.0.1:<ephemeral>/auth/callback`)
/// so system browser PKCE sign-in returns smoothly into the Desktop WebView in both dev and packaged builds.
#[derive(Default)]
pub struct OAuthLoopbackManager {
    entries: Arc<Mutex<HashMap<String, CallbackEntry>>>,
}

impl OAuthLoopbackManager {
    pub fn begin(&self, timeout: Duration) -> Result<LoopbackAuthStart, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|err| format!("Failed to bind local OAuth callback port: {err}"))?;
        let port = listener
            .local_addr()
            .map_err(|err| format!("Failed to inspect local OAuth port: {err}"))?
            .port();
        listener
            .set_nonblocking(true)
            .map_err(|err| format!("Failed to configure OAuth listener: {err}"))?;

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let callback_id = format!("oauth_{port}_{nanos}");
        let redirect_uri = format!("http://127.0.0.1:{port}/auth/callback");

        {
            let mut guard = self.entries.lock().expect("oauth loopback lock poisoned");
            guard.insert(callback_id.clone(), CallbackEntry::Pending);
        }

        let entries = Arc::clone(&self.entries);
        let id_clone = callback_id.clone();

        thread::spawn(move || {
            let deadline = Instant::now() + timeout;
            loop {
                if !entries
                    .lock()
                    .expect("oauth loopback lock poisoned")
                    .contains_key(&id_clone)
                {
                    return;
                }
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                        let mut buf = [0u8; 4096];
                        if let Ok(n) = stream.read(&mut buf)
                            && n > 0
                        {
                            let req_text = String::from_utf8_lossy(&buf[..n]);
                            if let Some(path_and_query) = req_text
                                .lines()
                                .next()
                                .and_then(|line| line.split_whitespace().nth(1))
                            {
                                let full_url = format!("http://127.0.0.1:{port}{path_and_query}");
                                // A dialog can be dismissed while the listener is reading.
                                let mut guard =
                                    entries.lock().expect("oauth loopback lock poisoned");
                                let Some(entry) = guard.get_mut(&id_clone) else {
                                    return;
                                };
                                *entry = CallbackEntry::Received(full_url);
                                drop(guard);
                                let html = concat!(
                                    "<!doctype html><html><head><meta charset='utf-8'>",
                                    "<title>Kipivo Desktop Authorized</title></head>",
                                    "<body style='font-family:-apple-system,BlinkMacSystemFont,sans-serif;",
                                    "display:flex;align-items:center;justify-content:center;height:100vh;",
                                    "background:#0b0d11;color:#eef2f8;margin:0'>",
                                    "<div style='text-align:center;max-width:420px;padding:24px'>",
                                    "<h2>Kipivo Desktop Authorized</h2>",
                                    "<p style='color:#9aa6bc'>Sign-in completed securely via PKCE. ",
                                    "You can close this browser tab and return to Kipivo Cockpit.</p>",
                                    "</div></body></html>"
                                );
                                let response = format!(
                                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                    html.len(),
                                    html
                                );
                                let _ = stream.write_all(response.as_bytes());
                                let _ = stream.flush();

                                return;
                            }
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        if Instant::now() >= deadline {
                            let mut guard = entries.lock().expect("oauth loopback lock poisoned");
                            if let Some(entry) = guard.get_mut(&id_clone) {
                                *entry = CallbackEntry::TimedOut;
                            }
                            return;
                        }
                        thread::sleep(Duration::from_millis(50));
                    }
                    Err(_) => {
                        let mut guard = entries.lock().expect("oauth loopback lock poisoned");
                        if let Some(entry) = guard.get_mut(&id_clone) {
                            *entry = CallbackEntry::TimedOut;
                        }
                        return;
                    }
                }
            }
        });

        Ok(LoopbackAuthStart {
            callback_id,
            redirect_uri,
        })
    }

    pub fn cancel(&self, callback_id: &str) {
        self.entries
            .lock()
            .expect("oauth loopback lock poisoned")
            .remove(callback_id);
    }

    pub fn poll(&self, callback_id: &str) -> LoopbackAuthPoll {
        let mut guard = self.entries.lock().expect("oauth loopback lock poisoned");
        match guard.get(callback_id).cloned() {
            Some(CallbackEntry::Pending) => LoopbackAuthPoll {
                status: "pending".to_string(),
                callback_url: None,
            },
            Some(CallbackEntry::Received(url)) => {
                guard.remove(callback_id);
                LoopbackAuthPoll {
                    status: "received".to_string(),
                    callback_url: Some(url),
                }
            }
            Some(CallbackEntry::TimedOut) => {
                guard.remove(callback_id);
                LoopbackAuthPoll {
                    status: "timeout".to_string(),
                    callback_url: None,
                }
            }
            None => LoopbackAuthPoll {
                status: "unknown".to_string(),
                callback_url: None,
            },
        }
    }
}

pub fn validate_external_http_url(url: &str) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(
            "Only http:// and https:// URLs may be opened in the system browser".to_string(),
        );
    }
    if url.contains('\n') || url.contains('\r') {
        return Err("URL must not contain control characters".to_string());
    }
    Ok(())
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    validate_external_http_url(url)?;

    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(url).status();

    #[cfg(target_os = "linux")]
    let status = Command::new("xdg-open").arg(url).status();

    #[cfg(target_os = "windows")]
    let status = Command::new("cmd").args(["/C", "start", "", url]).status();

    let exit = status.map_err(|err| format!("Failed to open system browser: {err}"))?;
    if !exit.success() {
        return Err(format!("System browser command exited with {exit}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpStream;

    #[test]
    fn external_url_validator_blocks_non_http_schemes() {
        assert!(validate_external_http_url("http://127.0.0.1:3000/desktop-sign-in").is_ok());
        assert!(validate_external_http_url("https://kipivo.dev/sign-in").is_ok());
        assert!(validate_external_http_url("file:///etc/passwd").is_err());
        assert!(validate_external_http_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn dismissing_login_releases_only_its_own_loopback_listener() {
        let mgr = OAuthLoopbackManager::default();
        let first = mgr.begin(Duration::from_secs(5)).unwrap();
        let next = mgr.begin(Duration::from_secs(5)).unwrap();
        mgr.cancel(&first.callback_id);
        mgr.cancel(&first.callback_id);
        let addr = first
            .redirect_uri
            .trim_start_matches("http://")
            .split('/')
            .next()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        while TcpListener::bind(addr).is_err() {
            assert!(Instant::now() < deadline, "cancelled listener stayed open");
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(mgr.poll(&first.callback_id).status, "unknown");
        assert_eq!(mgr.poll(&next.callback_id).status, "pending");
        mgr.cancel(&next.callback_id);
    }

    #[test]
    fn loopback_oauth_manager_captures_browser_callback_and_closes_listener() {
        let mgr = OAuthLoopbackManager::default();
        let started = mgr.begin(Duration::from_secs(5)).expect("start loopback");
        assert!(started.redirect_uri.starts_with("http://127.0.0.1:"));
        assert_eq!(mgr.poll(&started.callback_id).status, "pending");

        let addr = started
            .redirect_uri
            .trim_start_matches("http://")
            .split('/')
            .next()
            .expect("host:port");
        let mut client = TcpStream::connect(addr).expect("connect to loopback");
        client
            .write_all(
                b"GET /auth/callback?code=code_1234567890abcdef&state=state_xyz HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
            )
            .expect("write callback");
        let mut resp = String::new();
        let _ = client.read_to_string(&mut resp);
        assert!(resp.contains("Kipivo Desktop Authorized"));

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut received = None;
        while Instant::now() < deadline {
            let poll = mgr.poll(&started.callback_id);
            if poll.status == "received" {
                received = poll.callback_url;
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }

        let callback_url = received.expect("expected callback_url");
        assert!(callback_url.contains("code=code_1234567890abcdef"));
        assert!(callback_url.contains("state=state_xyz"));
    }
}
