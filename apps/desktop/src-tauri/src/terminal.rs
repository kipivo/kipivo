//! The local main WebView owns a bounded set of shells, independent of chat turns.
use kipivo_agent::pty::{
    Size, Terminal, TerminalError,
    TerminalError::{TerminalClosed, TerminalLimit, TerminalUnavailable},
    TerminalIo,
};
use std::{collections::BTreeMap, sync::Mutex};
use tauri::{Manager, Runtime, Webview};

#[derive(Default)]
struct Pool {
    next: u32,
    // Reserve a slot before launching. A reload also invalidates pending opens.
    tabs: BTreeMap<u32, Option<Terminal>>,
}

impl Pool {
    fn reserve(&mut self) -> Result<u32, TerminalError> {
        if self.tabs.len() >= 4 {
            return Err(TerminalLimit);
        }
        self.next = self.next.checked_add(1).ok_or(TerminalLimit)?;
        self.tabs.insert(self.next, None);
        Ok(self.next)
    }

    fn get(&self, id: u32) -> Result<&Terminal, TerminalError> {
        self.tabs
            .get(&id)
            .and_then(Option::as_ref)
            .ok_or(TerminalClosed)
    }
}

#[derive(Default)]
pub struct Terminals(Mutex<Pool>);

impl Terminals {
    fn lock(&self) -> std::sync::MutexGuard<'_, Pool> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }

    pub fn reset(&self) {
        let tabs = std::mem::take(&mut self.lock().tabs);
        drop(tabs);
    }

    fn io(&self, id: u32) -> Result<TerminalIo, TerminalError> {
        Ok(self.lock().get(id)?.io())
    }
}

fn sessions<R: Runtime>(webview: &Webview<R>) -> Result<&Terminals, TerminalError> {
    if webview.label() != "main" {
        return Err(TerminalUnavailable);
    }
    Ok(webview.state::<Terminals>().inner())
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, TerminalError> + Send + 'static,
) -> Result<T, TerminalError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| TerminalUnavailable)?
}

#[tauri::command]
pub async fn open_terminal<R: Runtime>(
    webview: Webview<R>,
    size: Size,
) -> Result<u32, TerminalError> {
    let sessions = sessions(&webview)?;
    let id = sessions.lock().reserve()?;
    let result = match crate::chat::workspace(&webview.window()).await {
        Ok(folder) => blocking(move || Terminal::open(&folder, size)).await,
        Err(_) => Err(TerminalUnavailable),
    };
    let mut pool = sessions.lock();
    match result {
        Ok(terminal) => {
            *pool.tabs.get_mut(&id).ok_or(TerminalClosed)? = Some(terminal);
            Ok(id)
        }
        Err(error) => {
            pool.tabs.remove(&id);
            Err(error)
        }
    }
}

// The renderer requests the next chunk only after xterm has consumed this one.
#[tauri::command]
pub async fn read_terminal<R: Runtime>(
    webview: Webview<R>,
    id: u32,
) -> Result<Vec<u8>, TerminalError> {
    let io = sessions(&webview)?.io(id)?;
    blocking(move || io.read()).await
}

#[tauri::command]
pub async fn write_terminal<R: Runtime>(
    webview: Webview<R>,
    id: u32,
    data: Vec<u8>,
) -> Result<(), TerminalError> {
    let io = sessions(&webview)?.io(id)?;
    blocking(move || io.write(&data)).await
}

#[tauri::command]
pub fn resize_terminal<R: Runtime>(
    webview: Webview<R>,
    id: u32,
    size: Size,
) -> Result<(), TerminalError> {
    sessions(&webview)?.lock().get(id)?.resize(size)
}

#[tauri::command]
pub async fn close_terminal<R: Runtime>(
    webview: Webview<R>,
    id: u32,
) -> Result<bool, TerminalError> {
    let tab = sessions(&webview)?.lock().tabs.remove(&id);
    blocking(move || Ok(tab.is_some())).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc;

    #[test]
    fn reset_invalidates_opening_tabs_without_recycling_ids() {
        let sessions = Terminals::default();
        for id in 1..=4 {
            assert_eq!(sessions.lock().reserve(), Ok(id));
        }
        assert_eq!(sessions.lock().reserve(), Err(TerminalLimit));
        sessions.reset();
        assert_eq!(sessions.lock().reserve(), Ok(5));
        assert!(!sessions.lock().tabs.contains_key(&1));
        assert!(matches!(sessions.io(1), Err(TerminalClosed)));
    }

    #[test]
    fn terminal_errors_are_stable_codes() {
        let errors = ipc::samples!(TerminalError {
            TerminalUnavailable,
            TerminalClosed,
            TerminalLimit,
            TerminalInvalidInput,
        });
        assert_eq!(
            serde_json::json!(errors),
            ipc::contract()["errors"]["terminal"]
        );
    }
}
