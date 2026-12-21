use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

use super::{AgentError, ThreadId};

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

pub(super) fn command(directory: &Path, thread: Option<&ThreadId>) -> Result<Command, AgentError> {
    prepare(directory, thread, env::var_os("KIPIVO_CODEX_BIN"))
}

fn prepare(
    directory: &Path,
    thread: Option<&ThreadId>,
    binary: Option<OsString>,
) -> Result<Command, AgentError> {
    let dirs = search_dirs();
    let bin = resolve(binary, &dirs).ok_or(AgentError::CodexUnavailable)?;
    #[cfg(windows)]
    let directory = working_directory(directory, &bin)?;
    let path = env::join_paths(
        bin.parent()
            .into_iter()
            .chain(dirs.iter().map(PathBuf::as_path)),
    )
    .map_err(|_| AgentError::CodexUnavailable)?;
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
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(thread) = thread {
        command.args(["resume", &thread.0]);
    }
    // The prompt is sent over stdin. Never pass it as a command or an argument.
    command.arg("-");
    Ok(command)
}

#[cfg(windows)]
fn working_directory<'a>(directory: &'a Path, binary: &Path) -> Result<&'a Path, AgentError> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn batch_launchers_get_a_drive_path_and_never_fall_back_from_unc() {
        let cmd = Path::new("codex.CMD");
        assert_eq!(
            working_directory(Path::new(r"\\?\C:\Project Files\工作区"), cmd).unwrap(),
            Path::new(r"C:\Project Files\工作区")
        );
        for raw in [
            r"\\server\share\work",
            r"\\?\UNC\server\share\work",
            r"\\?\C:\work.",
        ] {
            let path = Path::new(raw);
            assert_eq!(
                working_directory(path, cmd),
                Err(AgentError::FolderUnavailable)
            );
            assert_eq!(
                working_directory(path, Path::new("codex.exe")).unwrap(),
                path
            );
        }
    }

    #[test]
    fn both_turns_use_the_same_read_only_policy_and_stdin() {
        let binary = env::current_exe().unwrap();
        let thread = ThreadId("123-ab".into());
        for handle in [None, Some(&thread)] {
            let command = prepare(Path::new("."), handle, Some(binary.clone().into())).unwrap();
            let mut expected = vec![
                "exec",
                "--json",
                "--sandbox",
                "read-only",
                "--ignore-user-config",
                "--ignore-rules",
                "--skip-git-repo-check",
            ];
            if handle.is_some() {
                expected.extend(["resume", "123-ab"]);
            }
            expected.push("-");
            let command = command.as_std();
            assert_eq!(command.get_program(), binary);
            assert_eq!(command.get_args().collect::<Vec<_>>(), expected);
        }
    }

    #[test]
    fn only_absolute_overrides_are_allowed() {
        let current = env::current_exe().unwrap();
        assert_eq!(resolve(Some(current.clone().into()), &[]), Some(current));
        assert_eq!(resolve(Some("./codex".into()), &[]), None);
    }
}
