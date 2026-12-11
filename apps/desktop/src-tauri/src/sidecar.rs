use std::collections::HashMap;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::Serialize;

use crate::uds_bridge::{probe_daemon_socket, proxy_rpc_over_uds, read_daemon_discovery};

#[derive(Debug, Clone)]
pub struct DaemonSpawnSpec {
    pub program: String,
    pub args: Vec<String>,
    pub state_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStatusSnapshot {
    pub running: bool,
    pub managed_by_desktop: bool,
    pub keep_running_on_window_close: bool,
    pub host_id: Option<String>,
    pub pid: Option<u32>,
    pub version: Option<String>,
}

struct SidecarState {
    child: Option<Child>,
    state_dir: Option<String>,
    keep_running_on_window_close: bool,
}

/// Manages the bundled Kipivo Core daemon child lifecycle from the Tauri 2 shell.
/// - Reuses an already-running healthy daemon if present.
/// - Preserves background tasks when the desktop window is closed (configurable).
/// - Guarantees clean RPC shutdown + child kill fallback on explicit app exit.
pub struct DaemonSidecarManager {
    inner: Mutex<SidecarState>,
}

impl Default for DaemonSidecarManager {
    fn default() -> Self {
        Self::new(None)
    }
}

impl DaemonSidecarManager {
    pub fn new(state_dir: Option<String>) -> Self {
        Self {
            inner: Mutex::new(SidecarState {
                child: None,
                state_dir,
                keep_running_on_window_close: true,
            }),
        }
    }

    pub fn set_keep_running_on_window_close(&self, keep_alive: bool) -> bool {
        let mut guard = self.inner.lock().expect("sidecar lock poisoned");
        guard.keep_running_on_window_close = keep_alive;
        guard.keep_running_on_window_close
    }

    pub fn keep_running_on_window_close(&self) -> bool {
        let guard = self.inner.lock().expect("sidecar lock poisoned");
        guard.keep_running_on_window_close
    }

    pub fn status(&self) -> DaemonStatusSnapshot {
        let mut guard = self.inner.lock().expect("sidecar lock poisoned");
        if let Some(child) = guard.child.as_mut()
            && let Ok(Some(_)) = child.try_wait()
        {
            guard.child = None;
        }
        let managed = guard.child.is_some();
        let keep_alive = guard.keep_running_on_window_close;
        let state_dir = guard.state_dir.clone();
        drop(guard);

        if let Ok(discovery) = read_daemon_discovery(state_dir.as_deref())
            && probe_daemon_socket(&discovery)
        {
            return DaemonStatusSnapshot {
                running: true,
                managed_by_desktop: managed,
                keep_running_on_window_close: keep_alive,
                host_id: Some(discovery.host_id),
                pid: Some(discovery.pid),
                version: Some(discovery.version),
            };
        }

        DaemonStatusSnapshot {
            running: false,
            managed_by_desktop: managed,
            keep_running_on_window_close: keep_alive,
            host_id: None,
            pid: None,
            version: None,
        }
    }

    /// Cold-starts the daemon sidecar if no healthy daemon is listening yet.
    pub fn spawn_managed_child(&self, spec: &DaemonSpawnSpec) -> Result<u32, String> {
        let mut guard = self.inner.lock().expect("sidecar lock poisoned");
        if let Some(child) = guard.child.as_mut()
            && child.try_wait().map_err(|e| e.to_string())?.is_none()
        {
            return Ok(child.id());
        }

        let child = Command::new(&spec.program)
            .args(&spec.args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|err| format!("Failed to spawn sidecar '{}': {err}", spec.program))?;

        let pid = child.id();
        guard.state_dir = spec.state_dir.clone();
        guard.child = Some(child);
        Ok(pid)
    }

    /// Graceful RPC shutdown followed by bounded wait and forced kill fallback so zero orphan processes remain.
    pub fn shutdown_graceful(&self, timeout: Duration) {
        let (child_opt, state_dir) = {
            let mut guard = self.inner.lock().expect("sidecar lock poisoned");
            (guard.child.take(), guard.state_dir.clone())
        };

        let Some(mut child) = child_opt else {
            return;
        };

        // Attempt clean oRPC shutdown so SQLite WAL checkpoints and kipivod terminates cleanly.
        let mut headers = HashMap::new();
        headers.insert("content-type".to_string(), "application/json".to_string());
        let _ = proxy_rpc_over_uds(
            "POST",
            "/rpc/daemon/shutdown",
            headers,
            Some(BASE64.encode(br#"{"json":{"reason":"desktop app exit"}}"#)),
            state_dir.as_deref(),
        );

        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(25));
        }

        let _ = child.kill();
        let _ = child.wait();
    }
}

impl Drop for DaemonSidecarManager {
    fn drop(&mut self) {
        self.shutdown_graceful(Duration::from_millis(500));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidecar_manager_tracks_child_and_cleans_up_on_shutdown() {
        let mgr = DaemonSidecarManager::new(None);
        assert!(mgr.keep_running_on_window_close());
        assert!(!mgr.set_keep_running_on_window_close(false));

        #[cfg(unix)]
        let spec = DaemonSpawnSpec {
            program: "/bin/sh".to_string(),
            args: vec!["-c".to_string(), "sleep 30".to_string()],
            state_dir: None,
        };
        #[cfg(windows)]
        let spec = DaemonSpawnSpec {
            program: "cmd".to_string(),
            args: vec!["/C".to_string(), "timeout /T 30 /NOBREAK".to_string()],
            state_dir: None,
        };

        let pid = mgr.spawn_managed_child(&spec).expect("spawn test child");
        assert!(pid > 0);
        assert!(mgr.status().managed_by_desktop);

        mgr.shutdown_graceful(Duration::from_millis(100));
        assert!(!mgr.status().managed_by_desktop);
    }
}
