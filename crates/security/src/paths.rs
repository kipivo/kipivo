use std::fs;
use std::path::{Component, Path, PathBuf};

pub const MAX_FILE_BYTES: u64 = 1024 * 1024;

// Match the Go host's simple lowercase mapping. In particular U+0130 maps
// to one 'i', not an 'i' followed by a combining dot. Never rewrite the path.
fn policy_name(name: &str) -> String {
    if name.is_ascii() {
        return name.to_ascii_lowercase();
    }
    name.chars()
        .map(|ch| ch.to_lowercase().next().unwrap_or(ch))
        .collect()
}

pub fn is_blocked_name(name: &str) -> bool {
    if cfg!(windows) && (name.contains(':') || name.ends_with(['.', ' '])) {
        return true;
    }
    let lower = policy_name(name);
    if matches!(
        lower.as_str(),
        "." | ".."
            | ".git"
            | ".pi"
            | ".codex"
            | ".agents"
            | ".kipivo"
            | ".kipivo-dev"
            | ".kipivo-mygo"
            | ".env"
            | ".ssh"
            | ".aws"
            | ".npmrc"
            | ".netrc"
            | ".pgpass"
            | "id_rsa"
            | "id_ed25519"
            | "id_ecdsa"
            | "id_dsa"
            | "node_modules"
            | "target"
            | "dist"
            | ".output"
            | ".nitro"
            | ".cache"
            | ".turbo"
    ) {
        return true;
    }
    if lower.starts_with(".env.") {
        return true;
    }
    if let Some((_, ext)) = lower.rsplit_once('.')
        && matches!(ext, "pem" | "key" | "p12" | "pfx" | "kdbx")
    {
        return true;
    }
    false
}

fn is_sensitive_root_component(name: &str) -> bool {
    let lower = policy_name(name);
    matches!(
        lower.as_str(),
        ".git"
            | ".pi"
            | ".codex"
            | ".agents"
            | ".kipivo"
            | ".kipivo-dev"
            | ".kipivo-mygo"
            | ".env"
            | ".ssh"
            | ".aws"
    ) || lower.starts_with(".env.")
}

pub(super) fn validate_no_control(value: &str) -> Result<(), String> {
    if value.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n') {
        return Err("path contains control characters".to_string());
    }
    Ok(())
}

pub fn canonical_root(raw: &str) -> Result<PathBuf, String> {
    validate_no_control(raw)?;
    let path = Path::new(raw);
    if !path.is_absolute() {
        return Err("root must be an absolute path".to_string());
    }
    let root = fs::canonicalize(path).map_err(|_| "root directory unavailable".to_string())?;
    if root.parent().is_none() {
        return Err("root cannot be filesystem root".to_string());
    }
    if !root.is_dir() {
        return Err("root must be a directory".to_string());
    }
    for comp in root.components() {
        if let Component::Normal(part) = comp
            && let Some(text) = part.to_str()
            && is_sensitive_root_component(text)
        {
            return Err("root overlaps a sensitive directory".to_string());
        }
    }
    Ok(root)
}

pub fn resolve_inside_dir(root: &Path, raw: &str) -> Result<PathBuf, String> {
    validate_no_control(raw)?;
    let candidate = if Path::new(raw).is_absolute() {
        PathBuf::from(raw)
    } else {
        root.join(raw)
    };
    let resolved =
        fs::canonicalize(&candidate).map_err(|_| "directory does not exist".to_string())?;
    if !resolved.is_dir() {
        return Err("path is not a directory".to_string());
    }
    if !resolved.starts_with(root) {
        return Err("directory escapes project root".to_string());
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_secret_names_without_blocking_ordinary_project_files() {
        for name in [
            ".env.local",
            ".SSH",
            "id_ed25519",
            "token.PEM",
            "vault.kdbx",
            "DİST",
            "İD_DSA",
            "notes.Key",
        ] {
            assert!(is_blocked_name(name), "{name}");
        }
        assert!(is_sensitive_root_component(".KiPiVo"));
        assert!(is_sensitive_root_component(".KİPİVO"));
        assert!(is_sensitive_root_component(".ENV.development"));
        assert!(!is_blocked_name("environment.ts"));
        assert!(!is_sensitive_root_component("repo"));
    }
}
