#![forbid(unsafe_code)]
mod frames;
mod transport;

use crate::uds_bridge::read_daemon_discovery;
use serde::Serialize;
use std::sync::Mutex;
use tauri::async_runtime::{JoinHandle, spawn};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SseFramePayload {
    pub workspace_id: String,
    pub event_name: String,
    pub data_json: String,
}
struct Subscription {
    id: String,
    task: JoinHandle<()>,
}
impl Drop for Subscription {
    fn drop(&mut self) {
        self.task.abort();
    }
}
#[derive(Default)]
pub struct SseBridgeManager {
    active: Mutex<Option<Subscription>>,
}
impl SseBridgeManager {
    pub fn stop_active(&self) {
        if let Ok(mut active) = self.active.lock() {
            active.take();
        }
    }
    pub fn unsubscribe(&self, id: &str) -> bool {
        self.active
            .lock()
            .is_ok_and(|mut active| active.take_if(|s| s.id == id).is_some())
    }
    pub fn subscribe<F>(
        &self,
        id: String,
        workspace_id: String,
        after_seq: u64,
        state_dir: Option<String>,
        on_frame: F,
    ) -> Result<(), String>
    where
        F: Fn(SseFramePayload) + Send + Sync + 'static,
    {
        let discovery = read_daemon_discovery(state_dir.as_deref())?;
        let mut active = self.active.lock().map_err(|_| "Subscription unavailable")?;
        active.take();
        let task = spawn(async move {
            let _ = transport::stream(&discovery, &workspace_id, after_seq, &on_frame).await;
            on_frame(SseFramePayload {
                workspace_id,
                event_name: "stream_closed".into(),
                data_json: "{}".into(),
            });
        });
        *active = Some(Subscription { id, task });
        Ok(())
    }
}
