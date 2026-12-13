use super::*;
pub(super) fn bundled_spec(
    bin: &std::path::Path,
    state_dir: Option<String>,
) -> Option<DaemonSpawnSpec> {
    let node = bin.join(if cfg!(windows) { "node.exe" } else { "node" });
    let runner = bin.join(if cfg!(windows) {
        "kipivod.exe"
    } else {
        "kipivod"
    });
    let entry = if cfg!(target_os = "macos") {
        bin.parent()?.join("Resources/cli/dist/index.js")
    } else {
        bin.join("cli/dist/index.js")
    };
    if !node.is_file() || !runner.is_file() || !entry.is_file() {
        return None;
    }
    let mut args = vec![
        entry.to_str()?.to_string(),
        "serve".into(),
        "--runner-bin".into(),
        runner.to_str()?.to_string(),
    ];
    if let Some(dir) = &state_dir {
        args.extend(["--state-dir".into(), dir.clone()]);
    }
    Some(DaemonSpawnSpec {
        program: node.to_str()?.to_string(),
        args,
        state_dir,
    })
}

pub(super) fn build_daemon_spec(state_dir: Option<String>) -> Result<DaemonSpawnSpec, String> {
    if let Some(spec) = std::env::current_exe()
        .ok()
        .and_then(|exe| bundled_spec(exe.parent()?, state_dir.clone()))
    {
        return Ok(spec);
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));

    // Search upward from cwd (handles running from `apps/desktop/src-tauri` or repo root)
    let mut roots = vec![cwd.clone()];
    let mut cursor = cwd.as_path();
    for _ in 0..4 {
        if let Some(parent) = cursor.parent() {
            roots.push(parent.to_path_buf());
            cursor = parent;
        }
    }

    let runner_bin = std::env::var("KIPIVO_RUNNER_BIN")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.exists())
        .or_else(|| {
            for r in &roots {
                for rel in ["target/release/kipivod", "target/debug/kipivod"] {
                    let cand = r.join(rel);
                    if cand.exists() {
                        return Some(cand);
                    }
                }
            }
            let home_bin = PathBuf::from(&home).join(".kipivo/bin/kipivod");
            home_bin.exists().then_some(home_bin)
        });

    let mut extra_args = Vec::new();
    if let Some(dir) = &state_dir {
        extra_args.extend(["--state-dir".to_string(), dir.clone()]);
    }
    if let Some(bin) = runner_bin {
        extra_args.push("--runner-bin".to_string());
        extra_args.push(bin.to_string_lossy().to_string());
    }

    // 1. Installed `kipivo` binary under ~/.kipivo/bin/kipivo
    let installed_cli = PathBuf::from(&home).join(".kipivo/bin/kipivo");
    if installed_cli.exists() {
        let mut args = vec!["serve".to_string()];
        args.extend(extra_args);
        return Ok(DaemonSpawnSpec {
            program: installed_cli.to_string_lossy().to_string(),
            args,
            state_dir,
        });
    }

    // 2. Monorepo built CLI entry `apps/cli/dist/index.js` launched via Node 24
    for r in &roots {
        let cli_entry = r.join("apps/cli/dist/index.js");
        if cli_entry.exists() {
            let node_bin = std::env::var("KIPIVO_NODE_BIN")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .unwrap_or_else(|| "node".to_string());
            let mut args = vec![cli_entry.to_string_lossy().to_string(), "serve".to_string()];
            args.extend(extra_args);
            return Ok(DaemonSpawnSpec {
                program: node_bin,
                args,
                state_dir,
            });
        }
    }

    // 3. Fallback to `kipivo` on PATH
    let mut args = vec!["serve".to_string()];
    args.extend(extra_args);
    Ok(DaemonSpawnSpec {
        program: "kipivo".to_string(),
        args,
        state_dir,
    })
}
