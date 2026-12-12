#![forbid(unsafe_code)]

use std::io::{BufRead, BufReader, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;

use crate::uds_bridge::read_daemon_discovery;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SseFramePayload {
    pub workspace_id: String,
    pub event_name: String,
    pub data_json: String,
}

#[derive(Default)]
pub struct SseBridgeManager {
    active_stop: Mutex<Option<Arc<AtomicBool>>>,
}

impl SseBridgeManager {
    pub fn stop_active(&self) {
        if let Ok(mut guard) = self.active_stop.lock()
            && let Some(flag) = guard.take()
        {
            flag.store(true, Ordering::SeqCst);
        }
    }

    pub fn subscribe<F>(
        &self,
        workspace_id: String,
        after_seq: u64,
        state_dir: Option<String>,
        on_frame: F,
    ) -> Result<(), String>
    where
        F: Fn(SseFramePayload) + Send + 'static,
    {
        self.stop_active();

        let discovery = read_daemon_discovery(state_dir.as_deref())?;
        let stop = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.active_stop.lock() {
            *guard = Some(Arc::clone(&stop));
        }

        thread::spawn(move || {
            let _ = stream_sse_over_uds(
                &discovery.socket_path,
                &discovery.token,
                &workspace_id,
                after_seq,
                Arc::clone(&stop),
                &on_frame,
            );
            if !stop.load(Ordering::SeqCst) {
                on_frame(SseFramePayload {
                    workspace_id,
                    event_name: "stream_closed".into(),
                    data_json: "{}".into(),
                });
            }
        });

        Ok(())
    }
}

#[cfg(unix)]
fn stream_sse_over_uds<F>(
    socket_path: &str,
    token: &str,
    workspace_id: &str,
    after_seq: u64,
    stop: Arc<AtomicBool>,
    on_frame: F,
) -> Result<(), String>
where
    F: Fn(SseFramePayload),
{
    use std::os::unix::net::UnixStream;

    let mut stream = UnixStream::connect(socket_path)
        .map_err(|err| format!("Failed to connect SSE UDS {socket_path}: {err}"))?;
    stream
        .set_read_timeout(Some(Duration::from_millis(250)))
        .map_err(|err| format!("Failed to configure SSE timeout: {err}"))?;

    let req = format!(
        "GET /events/stream?workspaceId={workspace_id}&afterSeq={after_seq} HTTP/1.1\r\n\
         Host: kipivo.local\r\n\
         Authorization: Bearer {token}\r\n\
         Accept: text/event-stream\r\n\
         Connection: keep-alive\r\n\r\n"
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|err| format!("Failed to write SSE request: {err}"))?;
    stream
        .flush()
        .map_err(|err| format!("Failed to flush SSE request: {err}"))?;

    let mut reader = BufReader::new(stream);
    // Drain HTTP response headers
    let mut header_line = String::new();
    loop {
        header_line.clear();
        match reader.read_line(&mut header_line) {
            Ok(0) => return Ok(()),
            Ok(_) => {
                if header_line == "\r\n" || header_line == "\n" {
                    break;
                }
            }
            Err(err)
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                if stop.load(Ordering::SeqCst) {
                    return Ok(());
                }
            }
            Err(err) => return Err(format!("SSE header read error: {err}")),
        }
    }

    let mut parser = SseLineParser::new(workspace_id.to_string());
    let mut line = String::new();
    while !stop.load(Ordering::SeqCst) {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if let Some(frame) = parser.push_line(&line) {
                    on_frame(frame);
                }
            }
            Err(err)
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                continue;
            }
            Err(_) => break,
        }
    }

    Ok(())
}

#[cfg(not(unix))]
fn stream_sse_over_uds<F>(
    _socket_path: &str,
    _token: &str,
    _workspace_id: &str,
    _after_seq: u64,
    _stop: Arc<AtomicBool>,
    _on_frame: F,
) -> Result<(), String>
where
    F: Fn(SseFramePayload),
{
    Ok(())
}

struct SseLineParser {
    workspace_id: String,
    current_event: String,
    data_lines: Vec<String>,
}

impl SseLineParser {
    fn new(workspace_id: String) -> Self {
        Self {
            workspace_id,
            current_event: "message".to_string(),
            data_lines: Vec::new(),
        }
    }

    fn push_line(&mut self, raw_line: &str) -> Option<SseFramePayload> {
        let line = raw_line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            if self.data_lines.is_empty() {
                self.current_event = "message".to_string();
                return None;
            }
            let payload = SseFramePayload {
                workspace_id: self.workspace_id.clone(),
                event_name: self.current_event.clone(),
                data_json: self.data_lines.join("\n"),
            };
            self.current_event = "message".to_string();
            self.data_lines.clear();
            return Some(payload);
        }
        // Ignore chunked transfer hex size lines and SSE comments
        if line.starts_with(':') || line.chars().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        if let Some(rest) = line.strip_prefix("event:") {
            self.current_event = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("data:") {
            self.data_lines.push(rest.trim().to_string());
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_line_parser_extracts_named_events_and_skips_comments() {
        let mut parser = SseLineParser::new("ws_1".to_string());
        assert_eq!(parser.push_line(": connected workspace=ws_1\n"), None);
        assert_eq!(parser.push_line("\n"), None);
        assert_eq!(parser.push_line("event: workspace_event\n"), None);
        assert_eq!(
            parser.push_line("data: {\"seq\":1,\"kind\":\"run.started\"}\n"),
            None
        );
        let frame = parser.push_line("\n").expect("should emit frame");
        assert_eq!(frame.workspace_id, "ws_1");
        assert_eq!(frame.event_name, "workspace_event");
        assert_eq!(frame.data_json, "{\"seq\":1,\"kind\":\"run.started\"}");
    }
}
