//! Launch the embedded Node.js bundles or the local development build.
use super::discovery::{bundled_node, installed};
use crate::AgentError;
use std::{
    env,
    path::{Path, PathBuf},
};
use tokio::process::Command;

// The renderer cannot select a script, runtime flags, profile directory or environment.
fn fnv1a_128(bytes: &[u8]) -> u128 {
    let mut hash: u128 = 0x6c62272e07bb0142_62b821756295c58d;
    for &byte in bytes {
        hash ^= u128::from(byte);
        hash = hash.wrapping_mul(0x0000000001000000_000000000000013b);
    }
    hash
}

fn check_private_dir(path: &Path, mask: u32) -> bool {
    let Ok(info) = path.symlink_metadata() else {
        return false;
    };
    if !info.is_dir() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if info.uid() != rustix::process::geteuid().as_raw() || info.mode() & mask != 0 {
            return false;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        let _ = mask;
        if info.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}

fn private_module_size(path: &Path) -> Option<u64> {
    let info = path.symlink_metadata().ok()?;
    if !info.is_file() || info.len() == 0 {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if info.uid() != rustix::process::geteuid().as_raw()
            || info.mode() & 0o077 != 0
            || info.nlink() != 1
        {
            return None;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if info.file_attributes() & 0x400 != 0 {
            return None;
        }
    }
    Some(info.len())
}

pub(super) fn dev_script(directory: &Path, kind: &str) -> Result<PathBuf, AgentError> {
    if !directory.is_absolute() || !check_private_dir(directory, 0o077) {
        return Err(AgentError::ProcessUnavailable);
    }
    let path = directory.join(match kind {
        "agent" => "agent.mjs",
        "service" => "service.mjs",
        _ => return Err(AgentError::ProcessUnavailable),
    });
    private_module_size(&path).ok_or(AgentError::ProcessUnavailable)?;
    Ok(path)
}

fn prune_cached_bundles(cache: &Path, kind: &str, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(cache) else {
        return;
    };
    let prefix = format!("{kind}-");
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name.starts_with(&prefix) && name.ends_with(".mjs") && entry.path() != keep {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

// Reuse a content-addressed copy under the user's private profile directory so
// repeated settings/service launches avoid rewriting 500+ KB temp scripts or
// leaking locked files on Windows when a detached service starts.
pub(super) fn cached_bundle(profile: &Path, kind: &str, bundle: &[u8]) -> Option<PathBuf> {
    use std::io::Write;
    let cache = profile.join("runtime-cache");
    for (dir, mask) in [(profile, 0o022u32), (cache.as_path(), 0o077u32)] {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        match builder.create(dir) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return None,
        }
        if !check_private_dir(dir, mask) {
            return None;
        }
    }
    let name = format!("{kind}-{:032x}.mjs", fnv1a_128(bundle));
    let target = cache.join(name);
    let expected = bundle.len() as u64;
    if private_module_size(&target) != Some(expected) {
        // Remove a damaged or permissive entry so the atomic publish can replace it.
        let _ = std::fs::remove_file(&target);
        let mut temp = tempfile::Builder::new()
            .prefix(".bundle-")
            .suffix(".mjs")
            .tempfile_in(&cache)
            .ok()?;
        temp.write_all(bundle).ok()?;
        temp.as_file().sync_all().ok()?;
        match temp.persist_noclobber(&target) {
            Ok(_) => {}
            Err(err) if err.error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return None,
        }
        if private_module_size(&target) != Some(expected) {
            return None;
        }
    }
    prune_cached_bundles(&cache, kind, &target);
    Some(target)
}

pub(crate) fn builtin(
    directory: &Path,
    profile: &Path,
    mode: &str,
) -> Result<(Command, Option<tempfile::TempPath>), AgentError> {
    use std::io::Write;
    let (kind, bundle): (&str, &[u8]) = match mode {
        "service" => (
            "service",
            include_bytes!(concat!(env!("OUT_DIR"), "/service.mjs")),
        ),
        _ => (
            "agent",
            include_bytes!(concat!(env!("OUT_DIR"), "/agent.mjs")),
        ),
    };
    if !profile.is_absolute() {
        return Err(AgentError::ProcessUnavailable);
    }
    let mut command = if let Some(name) = option_env!("KIPIVO_BUNDLED_NODE") {
        let host = env::current_exe().map_err(|_| AgentError::ProcessUnavailable)?;
        bundled_node(directory, &host, name)?
    } else {
        installed(directory, "node", env::var_os("KIPIVO_NODE_BIN"))?
    };
    let (script_path, temp_guard) = if bundle.is_empty() {
        // Only the source launcher sets this at compile time. Never consult the
        // running app's environment or allow an installer to load local scripts.
        let (Some(root), None) = (
            option_env!("KIPIVO_DEV_RUNTIME"),
            option_env!("KIPIVO_BUNDLED_NODE"),
        ) else {
            return Err(AgentError::ProcessUnavailable);
        };
        (dev_script(Path::new(root), kind)?, None)
    } else if let Some(cached) = cached_bundle(profile, kind, bundle) {
        (cached, None)
    } else {
        let mut file = tempfile::Builder::new()
            .suffix(".mjs")
            .tempfile()
            .map_err(|_| AgentError::ProcessStartFailed)?;
        file.write_all(bundle)
            .map_err(|_| AgentError::ProcessStartFailed)?;
        let path = file.into_temp_path();
        (path.to_path_buf(), Some(path))
    };
    command
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("KIPIVO_NATIVE_TOOLS")
        .arg(&script_path)
        .arg(mode)
        .arg(profile);
    if matches!(mode, "readOnly" | "workspaceWrite" | "fullAccess") {
        command.env("KIPIVO_NATIVE_TOOLS", "1");
    }
    Ok((command, temp_guard))
}
