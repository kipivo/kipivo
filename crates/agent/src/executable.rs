use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

use super::{AgentError, Interactive, Job};

const EXTERNAL_BIN: &str = "KIPIVO_ACP_BIN";

pub fn external_configured() -> bool {
    env::var_os(EXTERNAL_BIN).is_some_and(|path| Path::new(&path).is_absolute())
}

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

fn absolute_file(bin: OsString) -> Option<PathBuf> {
    let path = PathBuf::from(bin);
    (path.is_absolute() && path.is_file()).then_some(path)
}

fn resolve(name: &str, bin: Option<OsString>, dirs: &[PathBuf]) -> Option<PathBuf> {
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

pub(super) fn command(directory: &Path, job: &Job) -> Result<Command, AgentError> {
    match job {
        Job::Once { input, resume } => {
            if input.trim().is_empty() || input.chars().count() > 16_000 {
                return Err(AgentError::InvalidPrompt);
            }
            codex(
                directory,
                resume.as_deref(),
                env::var_os("KIPIVO_CODEX_BIN"),
            )
        }
        Job::Interactive(Interactive::External, _) => {
            external(directory, env::var_os(EXTERNAL_BIN))
        }
        Job::Interactive(Interactive::Pi, _) => pi(directory, env::var_os("KIPIVO_PI_BIN")),
    }
}

fn external(directory: &Path, binary: Option<OsString>) -> Result<Command, AgentError> {
    if !directory.is_dir() {
        return Err(AgentError::FolderUnavailable);
    }
    // No PATH discovery, command-line interpolation or renderer-supplied arguments.
    let bin = binary
        .and_then(absolute_file)
        .ok_or(AgentError::ProcessUnavailable)?;
    piped(directory, &bin, &search_dirs())
}

fn pi(directory: &Path, binary: Option<OsString>) -> Result<Command, AgentError> {
    let mut command = installed(directory, "pi", binary)?;
    // Limit the model's tools and ignore project-local configuration and plugins.
    command.args([
        "--mode",
        "rpc",
        "--no-session",
        "--tools",
        "read,grep,find,ls",
        "--no-extensions",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-themes",
        "--no-context-files",
        "--no-approve",
        "--offline",
    ]);
    Ok(command)
}

fn installed(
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

fn codex(
    directory: &Path,
    resume: Option<&str>,
    binary: Option<OsString>,
) -> Result<Command, AgentError> {
    // The only variable argument must be one identifier, never a flag or path.
    if let Some(id) = resume
        && (!(1..=64).contains(&id.len())
            || id.starts_with('-')
            || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-'))
    {
        return Err(AgentError::ProcessFailed);
    }
    let mut command = installed(directory, "codex", binary)?;
    command.args([
        "exec",
        "--json",
        "--sandbox",
        "read-only",
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
    ]);
    if let Some(id) = resume {
        command.args(["resume", id]);
    }
    // The prompt is sent over stdin. Never pass it as a command or an argument.
    command.arg("-");
    Ok(command)
}

fn piped(directory: &Path, bin: &Path, dirs: &[PathBuf]) -> Result<Command, AgentError> {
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
        for handle in [None, Some("123-ab")] {
            let command = codex(Path::new("."), handle, Some(binary.clone().into())).unwrap();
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
    fn external_requires_an_explicit_host_path_and_never_adds_arguments() {
        assert!(matches!(
            external(Path::new("."), None),
            Err(AgentError::ProcessUnavailable)
        ));
        assert!(matches!(
            external(Path::new("."), Some("agent".into())),
            Err(AgentError::ProcessUnavailable)
        ));
        let bin = env::current_exe().unwrap();
        let cmd = external(Path::new("."), Some(bin.clone().into())).unwrap();
        assert_eq!(cmd.as_std().get_program(), bin);
        assert_eq!(cmd.as_std().get_args().len(), 0);
    }

    #[test]
    fn resume_cannot_inject_a_flag_path_or_command() {
        for id in [
            "",
            "--last",
            "-a",
            "a b",
            "a/0",
            "a&b",
            "0\n1",
            &"a".repeat(65),
        ] {
            assert!(matches!(
                codex(Path::new("."), Some(id), None),
                Err(AgentError::ProcessFailed)
            ));
        }
    }

    #[test]
    fn installed_profiles_discover_only_their_own_binary_and_reject_invalid_overrides() {
        let dir = tempfile::tempdir().unwrap();
        let dirs = [dir.path().to_owned()];
        for name in ["codex", "pi"] {
            let file = dir.path().join(if cfg!(windows) {
                format!("{name}.cmd")
            } else {
                name.into()
            });
            std::fs::write(&file, "").unwrap();
            assert_eq!(resolve(name, None, &dirs), Some(file));
            assert_eq!(resolve(name, Some(name.into()), &dirs), None);
            assert_eq!(
                resolve(name, Some(dir.path().join("missing").into()), &dirs),
                None
            );
        }
    }

    #[test]
    fn pi_uses_a_fixed_ephemeral_rpc_profile_with_read_tools() {
        let bin = env::current_exe().unwrap();
        let cmd = pi(Path::new("."), Some(bin.clone().into())).unwrap();
        assert_eq!(cmd.as_std().get_program(), bin);
        assert!(cmd.as_std().get_args().eq(
            "--mode rpc --no-session --tools read,grep,find,ls --no-extensions --no-mcp \
             --no-skills --no-prompt-templates --no-themes --no-context-files --no-approve --offline"
            .split_whitespace()
        ));
    }
}
