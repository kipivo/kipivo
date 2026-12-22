//! Cross-platform binary discovery and piped command construction.
use crate::AgentError;
use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

pub(super) fn search_dirs() -> Vec<PathBuf> {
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
            for base in [".local/share/mise/installs/node", ".nvm/versions/node"] {
                let Ok(nodes) = home.join(base).read_dir() else {
                    continue;
                };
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
    if let Some(home) = env::home_dir() {
        dirs.extend(package_bin_dirs(&home));
    }
    dirs
}

// GUI launchers may not inherit the shell setup used by Bun or pnpm.
pub(super) fn package_bin_dirs(home: &Path) -> [PathBuf; 2] {
    let pnpm = if cfg!(target_os = "macos") {
        "Library/pnpm"
    } else if cfg!(windows) {
        "AppData/Local/pnpm"
    } else {
        ".local/share/pnpm"
    };
    [home.join(".bun/bin"), home.join(pnpm)]
}

pub(super) fn absolute_file(bin: OsString) -> Option<PathBuf> {
    let path = PathBuf::from(bin);
    (path.is_absolute() && path.is_file()).then_some(path)
}

pub(super) fn resolve(name: &str, bin: Option<OsString>, dirs: &[PathBuf]) -> Option<PathBuf> {
    if let Some(bin) = bin {
        return absolute_file(bin);
    }
    #[cfg(windows)]
    let names = [format!("{name}.exe"), format!("{name}.cmd")];
    #[cfg(not(windows))]
    let names = [name];

    dirs.iter()
        .flat_map(|dir| names.iter().map(|name| dir.join(name)))
        .find(|file| file.is_file())
}

// Packaged agents only use their sibling runtime, even if PATH or KIPIVO_NODE_BIN is set.
pub(super) fn bundled_node(
    directory: &Path,
    host: &Path,
    name: &str,
) -> Result<Command, AgentError> {
    if !directory.is_dir() {
        return Err(AgentError::FolderUnavailable);
    }
    if !host.is_absolute() || !matches!(name, "kipivo-node" | "kipivo-dev-node") {
        return Err(AgentError::ProcessUnavailable);
    }
    let path = host.with_file_name(format!("{name}{}", env::consts::EXE_SUFFIX));
    if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Err(AgentError::ProcessUnavailable);
    }
    piped(directory, &path, &[])
}

pub(super) fn installed(
    directory: &Path,
    name: &str,
    binary: Option<OsString>,
) -> Result<Command, AgentError> {
    if !directory.is_dir() {
        return Err(AgentError::FolderUnavailable);
    }
    let mut dirs = search_dirs();
    if name == "pi"
        && let Some(home) = env::home_dir()
    {
        dirs.push(home.join(".pi/agent/bin"));
    }
    let bin = resolve(name, binary, &dirs).ok_or(AgentError::ProcessUnavailable)?;
    piped(directory, &bin, &dirs)
}

pub(super) fn piped(directory: &Path, bin: &Path, dirs: &[PathBuf]) -> Result<Command, AgentError> {
    #[cfg(windows)]
    let directory = working_directory(directory, bin)?;
    let path = env::join_paths(
        bin.parent()
            .into_iter()
            .chain(dirs.iter().map(PathBuf::as_path)),
    )
    .map_err(|_| AgentError::ProcessUnavailable)?;
    let mut command = Command::new(bin);
    command
        .current_dir(directory)
        .env("PATH", path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    Ok(command)
}

#[cfg(windows)]
pub(super) fn working_directory<'a>(
    directory: &'a Path,
    binary: &Path,
) -> Result<&'a Path, AgentError> {
    // A native picker returns a canonical verbatim path. Only simplify a path
    // when its normal Win32 spelling refers to the same directory.
    let path = dunce::simplified(directory);
    let batch = binary
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
    // cmd.exe may silently fall back to its default directory for UNC paths.
    if batch && path.as_os_str().as_encoded_bytes().starts_with(br"\\") {
        return Err(AgentError::FolderUnavailable);
    }
    Ok(path)
}
