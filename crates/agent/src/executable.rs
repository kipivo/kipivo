use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

use super::{
    AgentError, CatalogSource, ChatAccess, Interactive, Job, ModelSettings, ReasoningEffort,
};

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
fn package_bin_dirs(home: &Path) -> [PathBuf; 2] {
    let pnpm = if cfg!(target_os = "macos") {
        "Library/pnpm"
    } else if cfg!(windows) {
        "AppData/Local/pnpm"
    } else {
        ".local/share/pnpm"
    };
    [home.join(".bun/bin"), home.join(pnpm)]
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

pub(super) fn command(
    directory: &Path,
    job: &Job,
    profile: Option<&Path>,
) -> Result<(Command, Option<tempfile::TempPath>), AgentError> {
    let cmd = match job {
        Job::Once {
            input,
            resume,
            access,
            model,
        } => {
            if input.trim().is_empty() || input.chars().count() > 16_000 {
                return Err(AgentError::InvalidPrompt);
            }
            codex(
                directory,
                resume.as_deref(),
                *access,
                model.as_ref(),
                env::var_os("KIPIVO_CODEX_BIN"),
            )
        }
        Job::Interactive(Interactive::External, _) => {
            external(directory, env::var_os(EXTERNAL_BIN))
        }
        Job::Interactive(Interactive::Kipivo(access), _) => {
            check_workspace(directory, *access)?;
            let mode = match access {
                ChatAccess::ReadOnly => "readOnly",
                ChatAccess::WorkspaceWrite => "workspaceWrite",
                ChatAccess::FullAccess => "fullAccess",
            };
            return builtin(
                directory,
                profile.ok_or(AgentError::ProcessUnavailable)?,
                mode,
            );
        }
        Job::Interactive(Interactive::Pi(access), _) => {
            return pi(directory, *access, env::var_os("KIPIVO_PI_BIN"));
        }
    }?;
    Ok((cmd, None))
}

// Packaged agents only use their sibling runtime, even if PATH or KIPIVO_NODE_BIN is set.
fn bundled_node(directory: &Path, host: &Path, name: &str) -> Result<Command, AgentError> {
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

// The renderer cannot select a script, runtime flags, profile directory or environment.
pub(super) fn builtin(
    directory: &Path,
    profile: &Path,
    mode: &str,
) -> Result<(Command, Option<tempfile::TempPath>), AgentError> {
    use std::io::Write;
    let bundle: &[u8] = match mode {
        "service" => include_bytes!(concat!(env!("OUT_DIR"), "/service.mjs")),
        _ => include_bytes!(concat!(env!("OUT_DIR"), "/agent.mjs")),
    };
    if bundle.is_empty() || !profile.is_absolute() {
        return Err(AgentError::ProcessUnavailable);
    }
    let mut command = if let Some(name) = option_env!("KIPIVO_BUNDLED_NODE") {
        let host = env::current_exe().map_err(|_| AgentError::ProcessUnavailable)?;
        bundled_node(directory, &host, name)?
    } else {
        installed(directory, "node", env::var_os("KIPIVO_NODE_BIN"))?
    };
    let mut file = tempfile::Builder::new()
        .suffix(".mjs")
        .tempfile()
        .map_err(|_| AgentError::ProcessStartFailed)?;
    file.write_all(bundle)
        .map_err(|_| AgentError::ProcessStartFailed)?;
    let path = file.into_temp_path();
    command
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("KIPIVO_NATIVE_TOOLS")
        .arg(&path)
        .arg(mode)
        .arg(profile);
    if matches!(mode, "readOnly" | "workspaceWrite" | "fullAccess") {
        command.env("KIPIVO_NATIVE_TOOLS", "1");
    }
    Ok((command, Some(path)))
}

// Only the trusted launcher chooses sidecars. A packaged build never consults
// the project, the environment or PATH for a missing tool.
pub(super) fn tool_path(browser: bool) -> Option<PathBuf> {
    let path = if let Some(name) = option_env!("KIPIVO_BUNDLED_NODE") {
        let prefix = name.strip_suffix("-node")?;
        let tool = if browser { "agent-browser" } else { "rg" };
        env::current_exe()
            .ok()?
            .with_file_name(format!("{prefix}-{tool}{}", env::consts::EXE_SUFFIX))
    } else {
        PathBuf::from(env::var_os(if browser {
            "KIPIVO_BROWSER_BIN"
        } else {
            "KIPIVO_RG_BIN"
        })?)
    };
    (path.is_absolute() && path.symlink_metadata().is_ok_and(|m| m.is_file())).then_some(path)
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

fn check_workspace(directory: &Path, access: ChatAccess) -> Result<(), AgentError> {
    // Recheck the picker's canonical path before granting writes, including on resume.
    if access != ChatAccess::ReadOnly && directory.canonicalize().ok().as_deref() != Some(directory)
    {
        return Err(AgentError::FolderUnavailable);
    }
    Ok(())
}

fn pi(
    directory: &Path,
    access: ChatAccess,
    binary: Option<OsString>,
) -> Result<(Command, Option<tempfile::TempPath>), AgentError> {
    let mut command = installed(directory, "pi", binary)?;
    check_workspace(directory, access)?;
    command.args(["--mode", "rpc"]);
    restrict_pi(&mut command, access);
    // Only the explicitly loaded extension can supply project_edit and project_write.
    // A failed load must never expose the unrestricted built-ins.
    let extension = if access == ChatAccess::WorkspaceWrite {
        use std::io::Write;
        let mut file = tempfile::Builder::new()
            .suffix(".mjs")
            .tempfile()
            .map_err(|_| AgentError::ProcessStartFailed)?;
        file.write_all(include_bytes!("pi-workspace.mjs"))
            .map_err(|_| AgentError::ProcessStartFailed)?;
        let path = file.into_temp_path();
        command.arg("--extension").arg(&path);
        Some(path)
    } else {
        None
    };
    Ok((command, extension))
}

fn restrict_pi(command: &mut Command, access: ChatAccess) {
    // Limit the model's tools and ignore project-local configuration and plugins.
    command.args([
        "--no-session",
        "--tools",
        match access {
            ChatAccess::ReadOnly => "read,grep,find,ls",
            ChatAccess::WorkspaceWrite => "read,grep,find,ls,project_edit,project_write",
            ChatAccess::FullAccess => "read,grep,find,ls,edit,write,bash",
        },
        "--no-extensions",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-themes",
        "--no-context-files",
        "--no-approve",
        "--offline",
    ]);
}

pub(super) fn catalog(directory: &Path, source: CatalogSource) -> Result<Command, AgentError> {
    let mut command = match source {
        CatalogSource::Codex => {
            let mut cmd = installed(directory, "codex", env::var_os("KIPIVO_CODEX_BIN"))?;
            cmd.args(["debug", "models", "--bundled"]);
            cmd
        }
        CatalogSource::Pi => {
            let (command, _) = pi(
                directory,
                ChatAccess::ReadOnly,
                env::var_os("KIPIVO_PI_BIN"),
            )?;
            return Ok(command);
        }
        CatalogSource::PiList => {
            let mut cmd = installed(directory, "pi", env::var_os("KIPIVO_PI_BIN"))?;
            restrict_pi(&mut cmd, ChatAccess::ReadOnly);
            cmd.arg("--list-models");
            cmd
        }
    };
    command.stdin(Stdio::null());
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
    access: ChatAccess,
    model: Option<&ModelSettings>,
    binary: Option<OsString>,
) -> Result<Command, AgentError> {
    // The resume argument must be one identifier, never a flag or path.
    if let Some(id) = resume
        && (!(1..=64).contains(&id.len())
            || id.starts_with('-')
            || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-'))
    {
        return Err(AgentError::ProcessFailed);
    }
    check_workspace(directory, access)?;
    let mut command = installed(directory, "codex", binary)?;
    command.args([
        "exec",
        "--json",
        "--sandbox",
        match access {
            ChatAccess::ReadOnly => "read-only",
            ChatAccess::WorkspaceWrite => "workspace-write",
            ChatAccess::FullAccess => "danger-full-access",
        },
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
    ]);
    if let Some(model) = model {
        if model.id.len() > 96
            || !model.id.starts_with(|c: char| c.is_ascii_alphanumeric())
            || !model
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return Err(AgentError::ProcessFailed);
        }
        command.args(["--model", &model.id]);
        if let Some(effort) = model.effort {
            let level = match effort {
                ReasoningEffort::None => "none",
                ReasoningEffort::Minimal => "minimal",
                ReasoningEffort::Low => "low",
                ReasoningEffort::Medium => "medium",
                ReasoningEffort::High => "high",
                ReasoningEffort::Xhigh => "xhigh",
                ReasoningEffort::Max => "max",
                ReasoningEffort::Ultra => "ultra",
                ReasoningEffort::Persistent => "persistent",
            };
            command
                .arg("-c")
                .arg(format!("model_reasoning_effort=\"{level}\""));
        }
        if model.fast {
            command.args(["-c", "service_tier=\"priority\""]);
        }
    }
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

    #[test]
    fn packaged_runtime_is_a_fixed_sibling_of_the_application() {
        let install = tempfile::tempdir().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let host = install.path().join("Kipivo");
        let launch = |name| bundled_node(workspace.path(), &host, name);
        for name in ["kipivo-node", "kipivo-dev-node"] {
            let filename = format!("{name}{}", env::consts::EXE_SUFFIX);
            std::fs::write(workspace.path().join(&filename), []).unwrap();
            assert!(matches!(launch(name), Err(AgentError::ProcessUnavailable)));
            let runtime = install.path().join(&filename);
            std::fs::write(&runtime, []).unwrap();
            let command = launch(name).unwrap();
            assert_eq!(command.as_std().get_program(), runtime);
            assert_eq!(command.as_std().get_current_dir(), Some(workspace.path()));
            assert!(command.as_std().get_args().next().is_none());
        }
        assert!(matches!(
            launch("node"),
            Err(AgentError::ProcessUnavailable)
        ));
        assert!(matches!(
            launch("../kipivo-node"),
            Err(AgentError::ProcessUnavailable)
        ));
    }

    #[cfg(unix)]
    #[test]
    fn packaged_runtime_does_not_follow_a_link_out_of_the_installation() {
        let install = tempfile::tempdir().unwrap();
        let host = install.path().join("Kipivo");
        std::os::unix::fs::symlink(
            env::current_exe().unwrap(),
            install.path().join("kipivo-node"),
        )
        .unwrap();
        assert!(matches!(
            bundled_node(install.path(), &host, "kipivo-node"),
            Err(AgentError::ProcessUnavailable)
        ));
    }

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
    fn first_and_resumed_turns_use_only_the_selected_sandbox_and_stdin() {
        let binary = env::current_exe().unwrap();
        let directory = env::current_dir().unwrap().canonicalize().unwrap();
        for (access, flag) in [
            (ChatAccess::ReadOnly, "read-only"),
            (ChatAccess::WorkspaceWrite, "workspace-write"),
            (ChatAccess::FullAccess, "danger-full-access"),
        ] {
            for handle in [None, Some("123-ab")] {
                let command = codex(
                    &directory,
                    handle,
                    access,
                    None,
                    Some(binary.clone().into()),
                )
                .unwrap();
                let mut expected = vec![
                    "exec",
                    "--json",
                    "--sandbox",
                    flag,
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
    }

    #[test]
    fn model_options_are_fixed_on_both_new_and_resumed_turns() {
        let binary = env::current_exe().unwrap();
        let settings = ModelSettings {
            id: "gpt-example.1".into(),
            effort: Some(ReasoningEffort::Xhigh),
            fast: true,
        };
        for resume in [None, Some("abc-12")] {
            let cmd = codex(
                Path::new("."),
                resume,
                ChatAccess::ReadOnly,
                Some(&settings),
                Some(binary.clone().into()),
            )
            .unwrap();
            let args: Vec<_> = cmd.as_std().get_args().collect();
            assert_eq!(
                &args[7..13],
                [
                    "--model",
                    "gpt-example.1",
                    "-c",
                    r#"model_reasoning_effort="xhigh""#,
                    "-c",
                    r#"service_tier="priority""#
                ]
            );
            assert_eq!(args[3], "read-only");
            assert_eq!(args.last().unwrap().to_str(), Some("-"));
        }
        for id in [
            "",
            "--other",
            "a/b",
            "x y",
            "x=1",
            "x;echo",
            &"x".repeat(97),
        ] {
            let model = ModelSettings {
                id: id.into(),
                effort: None,
                fast: false,
            };
            assert!(matches!(
                codex(
                    Path::new("."),
                    None,
                    ChatAccess::ReadOnly,
                    Some(&model),
                    Some(binary.clone().into())
                ),
                Err(AgentError::ProcessFailed)
            ));
        }
    }

    #[test]
    #[cfg(unix)]
    fn a_picked_directory_replaced_by_a_symlink_cannot_receive_writes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let project = root.join("project");
        let other = root.join("other");
        std::fs::create_dir(&project).unwrap();
        std::fs::create_dir(&other).unwrap();
        let selected = project.canonicalize().unwrap();
        std::fs::remove_dir(&project).unwrap();
        std::os::unix::fs::symlink(other, &project).unwrap();
        for access in [ChatAccess::WorkspaceWrite, ChatAccess::FullAccess] {
            assert!(matches!(
                pi(&selected, access, Some(env::current_exe().unwrap().into())),
                Err(AgentError::FolderUnavailable)
            ));
            assert!(matches!(
                codex(&selected, Some("ab-12"), access, None, None),
                Err(AgentError::FolderUnavailable)
            ));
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
                codex(Path::new("."), Some(id), ChatAccess::ReadOnly, None, None),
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
    fn a_desktop_launch_can_find_pi_installed_by_a_package_manager() {
        let home = tempfile::tempdir().unwrap();
        let dirs = package_bin_dirs(home.path());
        let name = if cfg!(windows) { "pi.exe" } else { "pi" };
        let bun = home.path().join(".bun/bin").join(name);
        for dir in &dirs {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join(name), "").unwrap();
        }
        assert_eq!(resolve("pi", None, &dirs), Some(bun.clone()));
        let pnpm = dirs[1].join(name);
        assert_eq!(
            resolve("pi", Some(pnpm.clone().into()), &dirs),
            Some(pnpm.clone())
        );
        std::fs::remove_file(bun).unwrap();
        assert_eq!(resolve("pi", None, &dirs), Some(pnpm));
    }

    #[test]
    fn pi_only_offers_unrestricted_tools_for_full_access() {
        let bin = env::current_exe().unwrap();
        let root = env::current_dir().unwrap().canonicalize().unwrap();
        let (cmd, extension) =
            pi(&root, ChatAccess::WorkspaceWrite, Some(bin.clone().into())).unwrap();
        let path = extension.unwrap();
        let args: Vec<_> = cmd.as_std().get_args().collect();
        assert_eq!(args[4], "read,grep,find,ls,project_edit,project_write");
        assert_eq!(args[args.len() - 2], "--extension");
        assert_eq!(args.last().unwrap(), &path.as_os_str());
        assert_eq!(
            std::fs::read(&path).unwrap(),
            include_bytes!("pi-workspace.mjs")
        );
        let (cmd, extension) = pi(&root, ChatAccess::FullAccess, Some(bin.into())).unwrap();
        assert!(extension.is_none());
        assert_eq!(
            cmd.as_std().get_args().nth(4).unwrap(),
            "read,grep,find,ls,edit,write,bash"
        );
    }

    #[test]
    fn pi_uses_a_fixed_ephemeral_rpc_profile_with_read_tools() {
        let bin = env::current_exe().unwrap();
        let (cmd, extension) = pi(
            Path::new("."),
            ChatAccess::ReadOnly,
            Some(bin.clone().into()),
        )
        .unwrap();
        assert!(extension.is_none());
        assert_eq!(cmd.as_std().get_program(), bin);
        assert!(cmd.as_std().get_args().eq(
            "--mode rpc --no-session --tools read,grep,find,ls --no-extensions --no-mcp \
             --no-skills --no-prompt-templates --no-themes --no-context-files --no-approve --offline"
            .split_whitespace()
        ));
    }
}
