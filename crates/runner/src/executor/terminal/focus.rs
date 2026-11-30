use std::{fs, path::Path, time::Duration};

use crate::{
    state::{Home, atomic_write},
    wire::valid_id,
};
use anyhow::{Context, Result, ensure};

fn local_tty() -> Option<String> {
    let output = std::process::Command::new("/bin/ps")
        .args(["-p", &std::process::id().to_string(), "-o", "tty="])
        .output()
        .ok()?;
    let value = std::str::from_utf8(&output.stdout).ok()?.trim();
    let tty = format!("/dev/{value}");
    valid_tty(&tty).then_some(tty)
}

fn valid_tty(value: &str) -> bool {
    value.strip_prefix("/dev/ttys").is_some_and(|suffix| {
        !suffix.is_empty() && suffix.len() <= 8 && suffix.bytes().all(|c| c.is_ascii_digit())
    })
}

pub(super) fn remember_terminal(folder: &Path, id: &str, app: &str) {
    let Some(tty) = local_tty() else {
        return;
    };
    if fs::create_dir_all(folder).is_err() {
        return;
    }
    if let Ok(entries) = fs::read_dir(folder) {
        for entry in entries.flatten().take(128) {
            if entry
                .metadata()
                .ok()
                .and_then(|meta| meta.modified().ok())
                .and_then(|date| date.elapsed().ok())
                .is_some_and(|age| age > Duration::from_secs(86_400))
            {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    let _ = atomic_write(&folder.join(id), format!("{app}\n{tty}").as_bytes());
}

pub fn focus_terminal(home: &Home, approval_id: &str) -> Result<()> {
    ensure!(valid_id(approval_id), "invalid approval identifier");
    ensure!(cfg!(target_os = "macos"), "terminal focus unavailable");
    let file = home.0.join("terminal-sessions").join(approval_id);
    ensure!(
        file.metadata()?.modified()?.elapsed()? < Duration::from_secs(86_400),
        "terminal session expired"
    );
    let data = fs::read_to_string(file)?;
    let (app, tty) = data
        .split_once('\n')
        .context("missing local terminal identifier")?;
    ensure!(valid_tty(tty), "invalid local terminal identifier");
    let script = match app {
        "ghostty" => include_str!("focus/ghostty.applescript"),
        "iterm" => include_str!("focus/iterm.applescript"),
        "terminal" => include_str!("focus/terminal.applescript"),
        _ => anyhow::bail!("unknown terminal application"),
    };
    let status = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", script, tty])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()?;
    ensure!(status.success(), "could not focus the registered terminal");
    Ok(())
}
