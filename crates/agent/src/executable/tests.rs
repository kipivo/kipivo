use super::bundle::{cached_bundle, dev_script};
#[cfg(windows)]
use super::discovery::working_directory;
use super::discovery::{bundled_node, package_bin_dirs, resolve};
use super::profiles::{codex, external, pi};
use crate::{AgentError, ChatAccess, ModelSettings, ReasoningEffort};
use std::{env, path::Path};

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
    let (cmd, extension) = pi(&root, ChatAccess::WorkspaceWrite, Some(bin.clone().into())).unwrap();
    let path = extension.unwrap();
    let args: Vec<_> = cmd.as_std().get_args().collect();
    assert_eq!(args[4], "read,grep,find,ls,project_edit,project_write");
    assert_eq!(args[args.len() - 2], "--extension");
    assert_eq!(args.last().unwrap(), &path.as_os_str());
    assert_eq!(
        std::fs::read(&path).unwrap(),
        include_bytes!("../pi-workspace.mjs")
    );
    let (cmd, extension) = pi(&root, ChatAccess::FullAccess, Some(bin.into())).unwrap();
    assert!(extension.is_none());
    assert_eq!(
        cmd.as_std().get_args().nth(4).unwrap(),
        "read,grep,find,ls,edit,write,bash"
    );
}

#[test]
fn development_runtime_accepts_only_private_nonempty_modules_at_fixed_paths() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    assert!(dev_script(Path::new("."), "agent").is_err());
    assert!(dev_script(root, "../worker").is_err());
    for kind in ["agent", "service"] {
        let path = root.join(format!("{kind}.mjs"));
        assert!(dev_script(root, kind).is_err());
        let file = tempfile::NamedTempFile::new_in(root).unwrap();
        file.persist(&path).unwrap();
        assert!(dev_script(root, kind).is_err());
        std::fs::write(&path, b"export {};").unwrap();
        assert_eq!(dev_script(root, kind).unwrap(), path);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let path = root.join("agent.mjs");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(dev_script(root, "agent").is_err());
        std::fs::remove_file(&path).unwrap();
        symlink(root.join("service.mjs"), path).unwrap();
        assert!(dev_script(root, "agent").is_err());
        std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(dev_script(root, "service").is_err());
    }
}

#[test]
fn embedded_bundles_are_cached_by_content_and_stale_versions_are_pruned() {
    let home = tempfile::tempdir().unwrap();
    let profile = home.path().join(".kipivo-dev");
    std::fs::create_dir(&profile).unwrap();
    let first = cached_bundle(&profile, "agent", b"first bundle").unwrap();
    assert_eq!(
        cached_bundle(&profile, "agent", b"first bundle").unwrap(),
        first
    );
    assert_eq!(std::fs::read(&first).unwrap(), b"first bundle");
    // A damaged or permissive cache entry is replaced atomically.
    std::fs::write(&first, b"bad").unwrap();
    assert_eq!(
        cached_bundle(&profile, "agent", b"first bundle").unwrap(),
        first
    );
    assert_eq!(std::fs::read(&first).unwrap(), b"first bundle");
    let next = cached_bundle(&profile, "agent", b"second bundle").unwrap();
    assert_ne!(next, first);
    assert!(!first.exists());
    assert_eq!(std::fs::read(&next).unwrap(), b"second bundle");
    // Different kinds keep their own cache entries.
    let service = cached_bundle(&profile, "service", b"service bundle").unwrap();
    assert!(next.exists());
    assert_ne!(service, next);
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
    assert!(
        cmd.as_std().get_args().eq(
            "--mode rpc --no-session --tools read,grep,find,ls --no-extensions --no-mcp \
         --no-skills --no-prompt-templates --no-themes --no-context-files --no-approve --offline"
                .split_whitespace()
        )
    );
}
