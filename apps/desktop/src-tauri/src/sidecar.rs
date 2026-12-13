use sha2::{Digest, Sha256};
use std::collections::HashMap;

use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::Serialize;

use crate::uds_bridge::{probe_daemon_socket, proxy_rpc_over_uds, read_daemon_discovery};

pub fn profile_dir(user_id: &str) -> Result<String, String> {
    if user_id.trim().is_empty() {
        return Err("Sign in required".into());
    }
    let base = match crate::uds_bridge::configured_state_dir()? {
        Some(dir) => PathBuf::from(dir),
        None => PathBuf::from(
            std::env::var("HOME")
                .or_else(|_| std::env::var("USERPROFILE"))
                .map_err(|_| "Home unavailable")?,
        )
        .join(".kipivo"),
    };
    let hash = Sha256::digest(user_id.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let users = base.join("users");
    let dir = users.join(hash);
    if users.is_symlink() || dir.is_symlink() {
        return Err("Invalid account path".into());
    }
    dir.into_os_string()
        .into_string()
        .map_err(|_| "Invalid profile path".to_owned())
}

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

    pub fn clear_login(&self) {
        if let Some(dir) = self
            .inner
            .lock()
            .expect("sidecar lock poisoned")
            .state_dir
            .clone()
        {
            let vault = crate::secret_store::LocalSecretStore::at_path(
                PathBuf::from(dir).join("desktop-session.json"),
            );
            let _ = vault.delete("session");
        }
    }

    pub fn select_account(&self, user_id: Option<&str>) -> Result<(), String> {
        let next = user_id.map(profile_dir).transpose()?;
        if self.inner.lock().expect("sidecar lock poisoned").state_dir != next {
            self.shutdown_graceful(Duration::from_secs(3));
            self.inner.lock().expect("sidecar lock poisoned").state_dir = next;
        }
        Ok(())
    }

    pub fn authorize_user(&self, user_id: &str) -> Result<String, String> {
        let expected = profile_dir(user_id)?;
        let guard = self.inner.lock().expect("sidecar lock poisoned");
        if guard.state_dir.as_ref() != Some(&expected) {
            return Err("Account changed".into());
        }
        Ok(expected)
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

        if state_dir.is_some()
            && let Ok(discovery) = read_daemon_discovery(state_dir.as_deref())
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

        if guard.state_dir != spec.state_dir {
            return Err("Account changed".into());
        }
        let mut command = Command::new(&spec.program);
        if let Some(dir) = &spec.state_dir
            && let Some(hash) = std::path::Path::new(dir).file_name()
        {
            command.env("KIPIVO_DESKTOP_PROFILE", hash);
        }
        let child = command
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

    /// Auto-discovers local `kipivo` CLI + `kipivod` binary, spawns `kipivo serve` if offline,
    /// and waits up to `wait_timeout` for UDS readiness so Desktop works with zero terminal commands.
    pub fn ensure_running(&self, wait_timeout: Duration) -> Result<DaemonStatusSnapshot, String> {
        let current = self.status();
        if current.running {
            return Ok(current);
        }

        let state_dir = self
            .inner
            .lock()
            .expect("sidecar lock poisoned")
            .state_dir
            .clone()
            .ok_or("Sign in required")?;
        let spec = build_daemon_spec(Some(state_dir))?;
        self.spawn_managed_child(&spec)?;

        let deadline = Instant::now() + wait_timeout;
        while Instant::now() < deadline {
            let snap = self.status();
            if snap.running {
                return Ok(snap);
            }
            thread::sleep(Duration::from_millis(100));
        }

        Ok(self.status())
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

fn bundled_spec(bin: &std::path::Path, state_dir: Option<String>) -> Option<DaemonSpawnSpec> {
    let node = bin.join(if cfg!(windows) { "node.exe" } else { "node" });
    let runner = bin.join(if cfg!(windows) {
        "kipivod.exe"
    } else {
        "kipivod"
    });
    let entry = if cfg!(target_os = "macos") {
        bin.parent()?.join("Resources/cli/dist/index.js")
    } else {
        bin.join("cli/dist/index.js")
    };
    if !node.is_file() || !runner.is_file() || !entry.is_file() {
        return None;
    }
    let mut args = vec![
        entry.to_str()?.to_string(),
        "serve".into(),
        "--runner-bin".into(),
        runner.to_str()?.to_string(),
    ];
    if let Some(dir) = &state_dir {
        args.extend(["--state-dir".into(), dir.clone()]);
    }
    Some(DaemonSpawnSpec {
        program: node.to_str()?.to_string(),
        args,
        state_dir,
    })
}

fn build_daemon_spec(state_dir: Option<String>) -> Result<DaemonSpawnSpec, String> {
    if let Some(spec) = std::env::current_exe()
        .ok()
        .and_then(|exe| bundled_spec(exe.parent()?, state_dir.clone()))
    {
        return Ok(spec);
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));

    // Search upward from cwd (handles running from `apps/desktop/src-tauri` or repo root)
    let mut roots = vec![cwd.clone()];
    let mut cursor = cwd.as_path();
    for _ in 0..4 {
        if let Some(parent) = cursor.parent() {
            roots.push(parent.to_path_buf());
            cursor = parent;
        }
    }

    let runner_bin = std::env::var("KIPIVO_RUNNER_BIN")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.exists())
        .or_else(|| {
            for r in &roots {
                for rel in ["target/release/kipivod", "target/debug/kipivod"] {
                    let cand = r.join(rel);
                    if cand.exists() {
                        return Some(cand);
                    }
                }
            }
            let home_bin = PathBuf::from(&home).join(".kipivo/bin/kipivod");
            home_bin.exists().then_some(home_bin)
        });

    let mut extra_args = Vec::new();
    if let Some(dir) = &state_dir {
        extra_args.extend(["--state-dir".to_string(), dir.clone()]);
    }
    if let Some(bin) = runner_bin {
        extra_args.push("--runner-bin".to_string());
        extra_args.push(bin.to_string_lossy().to_string());
    }

    // 1. Installed `kipivo` binary under ~/.kipivo/bin/kipivo
    let installed_cli = PathBuf::from(&home).join(".kipivo/bin/kipivo");
    if installed_cli.exists() {
        let mut args = vec!["serve".to_string()];
        args.extend(extra_args);
        return Ok(DaemonSpawnSpec {
            program: installed_cli.to_string_lossy().to_string(),
            args,
            state_dir,
        });
    }

    // 2. Monorepo built CLI entry `apps/cli/dist/index.js` launched via Node 24
    for r in &roots {
        let cli_entry = r.join("apps/cli/dist/index.js");
        if cli_entry.exists() {
            let node_bin = std::env::var("KIPIVO_NODE_BIN")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .unwrap_or_else(|| "node".to_string());
            let mut args = vec![cli_entry.to_string_lossy().to_string(), "serve".to_string()];
            args.extend(extra_args);
            return Ok(DaemonSpawnSpec {
                program: node_bin,
                args,
                state_dir,
            });
        }
    }

    // 3. Fallback to `kipivo` on PATH
    let mut args = vec!["serve".to_string()];
    args.extend(extra_args);
    Ok(DaemonSpawnSpec {
        program: "kipivo".to_string(),
        args,
        state_dir,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_switch_invalidates_previous_scope() {
        let manager = DaemonSidecarManager::default();
        assert!(manager.authorize_user("abc").is_err());
        manager.select_account(Some("abc")).unwrap();
        let dir = manager.authorize_user("abc").unwrap();
        assert!(dir.ends_with("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
        manager.select_account(Some("../abc")).unwrap();
        assert!(manager.authorize_user("abc").is_err());
        assert!(!manager.authorize_user("../abc").unwrap().contains(".."));
        manager.select_account(None).unwrap();
        assert!(manager.authorize_user("../abc").is_err());
    }

    #[test]
    fn sidecar_passes_state_root_as_a_single_argument() {
        let dir = "/tmp/kipivo demo";
        let spec = build_daemon_spec(Some(dir.into())).unwrap();
        assert_eq!(spec.state_dir.as_deref(), Some(dir));
        assert!(
            spec.args
                .windows(2)
                .any(|pair| pair == ["--state-dir", dir])
        );
        let default_spec = build_daemon_spec(None).unwrap();
        assert!(!default_spec.args.iter().any(|arg| arg == "--state-dir"));
    }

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
