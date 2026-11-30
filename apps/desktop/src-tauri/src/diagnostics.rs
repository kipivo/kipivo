use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::State;

#[derive(Deserialize, Serialize)]
pub struct Frame {
    line: u32,
    column: u32,
}

pub struct Diagnostics {
    directory: PathBuf,
    enabled: Arc<AtomicBool>,
}

impl Diagnostics {
    pub fn install(directory: PathBuf) -> Self {
        let enabled = Arc::new(AtomicBool::new(
            directory.join("diagnostics-enabled").is_file(),
        ));
        let permission = enabled.clone();
        let pending = directory.join("diagnostics-pending.json");
        std::panic::set_hook(Box::new(move |info| {
            eprintln!("Kipivo Desktop encountered an internal error.");
            if permission.load(Ordering::Relaxed)
                && let Some(location) = info.location()
                && let Ok(data) = serde_json::to_vec(&Frame {
                    line: location.line(),
                    column: location.column(),
                })
            {
                let _ = fs::write(&pending, data);
            }
        }));
        Self { directory, enabled }
    }
}

#[tauri::command]
pub fn desktop_diagnostics(
    state: State<'_, Diagnostics>,
    enabled: bool,
) -> Result<Option<Frame>, String> {
    let flag = state.directory.join("diagnostics-enabled");
    let pending = state.directory.join("diagnostics-pending.json");
    if !enabled {
        state.enabled.store(false, Ordering::Relaxed);
        let _ = fs::remove_file(flag);
        let _ = fs::remove_file(pending);
        return Ok(None);
    }
    fs::create_dir_all(&state.directory).map_err(|_| "Could not save diagnostic preference")?;
    fs::write(flag, "").map_err(|_| "Could not save diagnostic preference")?;
    state.enabled.store(true, Ordering::Relaxed);
    let report = fs::read(&pending)
        .ok()
        .filter(|data| data.len() <= 1024)
        .and_then(|data| serde_json::from_slice(&data).ok());
    let _ = fs::remove_file(pending);
    Ok(report)
}
