use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

const UNAVAILABLE: &str = "Install the Codex CLI and run codex login, then reopen Kipivo. You can also set KIPIVO_CODEX_BIN.";

fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<_> = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|dir| dir.is_absolute() && !dir.ends_with("node_modules/.bin"))
        .collect();
    #[cfg(windows)]
    if let Some(base) = env::var_os("APPDATA") {
        dirs.push(PathBuf::from(base).join("npm"));
    }
    // Finder and desktop launchers often have a much shorter PATH than a terminal.
    #[cfg(unix)]
    {
        dirs.extend(["/opt/homebrew/bin".into(), "/usr/local/bin".into()]);
        if let Some(home) = env::home_dir() {
            dirs.extend([home.join(".local/bin"), home.join(".cargo/bin")]);
            if let Ok(nodes) = home.join(".nvm/versions/node").read_dir() {
                let mut versions: Vec<_> = nodes.flatten().map(|v| v.path()).collect();
                versions.sort_by_cached_key(|p| {
                    p.file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .trim_start_matches('v')
                        .split('.')
                        .filter_map(|n| n.parse::<u32>().ok())
                        .collect::<Vec<_>>()
                });
                dirs.extend(versions.into_iter().rev().map(|p| p.join("bin")));
            }
        }
    }
    dirs
}

fn resolve(bin: Option<OsString>, dirs: &[PathBuf]) -> Option<PathBuf> {
    if let Some(bin) = bin {
        let path = PathBuf::from(bin);
        return (path.is_absolute() && path.is_file()).then_some(path);
    }
    #[cfg(windows)]
    let names = ["codex.exe", "codex.cmd"];
    #[cfg(not(windows))]
    let names = ["codex"];

    dirs.iter()
        .flat_map(|dir| names.iter().map(|name| dir.join(name)))
        .find(|file| file.is_file())
}

pub(crate) fn command(directory: &Path) -> Result<Command, &'static str> {
    let dirs = search_dirs();
    let bin = resolve(env::var_os("KIPIVO_CODEX_BIN"), &dirs).ok_or(UNAVAILABLE)?;
    let path = env::join_paths(
        bin.parent()
            .into_iter()
            .chain(dirs.iter().map(PathBuf::as_path)),
    )
    .map_err(|_| UNAVAILABLE)?;
    let mut command = Command::new(&bin);
    command
        .current_dir(directory)
        .env("PATH", path)
        .args([
            "exec",
            "--json",
            "--sandbox",
            "read-only",
            "--ignore-user-config",
            "--ignore-rules",
            "--skip-git-repo-check",
        ])
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    Ok(command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_absolute_overrides_are_allowed() {
        let current = env::current_exe().unwrap();
        assert_eq!(resolve(Some(current.clone().into()), &[]), Some(current));
        assert_eq!(resolve(Some("./codex".into()), &[]), None);
    }
}
