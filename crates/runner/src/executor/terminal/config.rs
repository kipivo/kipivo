use super::toml_hooks::{configured_toml, edit_toml, has_toml_hook};
use crate::state::{Home, atomic_write};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TerminalAgent {
    Claude,
    Codex,
    Antigravity,
}

impl TerminalAgent {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "antigravity" => Some(Self::Antigravity),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
        }
    }

    fn default_directory(self, home: &Path) -> PathBuf {
        match self {
            Self::Claude => std::env::var_os("CLAUDE_CONFIG_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".claude")),
            Self::Codex => std::env::var_os("CODEX_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".codex")),
            Self::Antigravity => home.join(".gemini").join("config"),
        }
    }
}

fn profile_file(home: &Home) -> PathBuf {
    home.0.join("terminal-profiles.json")
}

fn read_profiles(home: &Home) -> Result<BTreeMap<String, BTreeMap<String, PathBuf>>> {
    match fs::read(profile_file(home)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(error) => Err(error.into()),
    }
}

fn valid_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 80
        && label
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
}

pub fn terminal_profiles(home: &Home) -> Result<BTreeMap<String, Vec<String>>> {
    Ok(read_profiles(home)?
        .into_iter()
        .map(|(agent, paths)| {
            (
                agent,
                paths
                    .into_iter()
                    .filter(|(label, path)| valid_label(label) && path.is_dir())
                    .map(|(label, _)| label)
                    .collect(),
            )
        })
        .collect())
}

pub(crate) fn profile_home(home: &Home, agent: TerminalAgent, label: &str) -> Result<PathBuf> {
    ensure!(valid_label(label), "invalid account profile");
    let path = read_profiles(home)?
        .remove(agent.label())
        .and_then(|mut choices| choices.remove(label))
        .context("account profile is unavailable")?;
    ensure!(
        path.is_dir() && path.canonicalize()? == path,
        "account profile changed"
    );
    Ok(path)
}

pub fn managed_hooks(
    home: &Home,
    action: &str,
    agent: TerminalAgent,
    directory: Option<&Path>,
    binary: &Path,
) -> Result<String> {
    let user_home = std::env::home_dir().context("cannot locate home")?;
    let directory = directory
        .map(Path::to_path_buf)
        .unwrap_or_else(|| agent.default_directory(&user_home));
    if action == "install" {
        fs::create_dir_all(&directory)?;
    }
    if !directory.is_dir() {
        return Ok(format!("{}: unavailable", agent.label()));
    }
    let directory = directory.canonicalize()?;
    let config = match agent {
        TerminalAgent::Claude => directory.join("settings.json"),
        TerminalAgent::Codex => directory.join("hooks.json"),
        TerminalAgent::Antigravity => directory.join("hooks.json"),
    };
    if action == "install" || action == "remove" {
        let lock_file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(home.0.join("hook-config.lock"))?;
        lock_file.lock()?;
        let mut profiles = read_profiles(home)?;
        let paths = profiles.entry(agent.label().into()).or_default();
        let label = directory
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| valid_label(name))
            .context("directory needs a stable profile label")?;
        if action == "install" {
            ensure!(
                !paths.contains_key(label) || paths.get(label) == Some(&directory),
                "profile label already used"
            );
            paths.insert(label.into(), directory.clone());
        } else if paths.get(label) == Some(&directory) {
            paths.remove(label);
        }
        if agent != TerminalAgent::Antigravity {
            let command = relay_command(binary, agent)?;
            let install = action == "install";
            if let Some(mut document) = configured_toml(agent, &directory)? {
                if edit_toml(&mut document, &command, install)? {
                    atomic_write(
                        &directory.join("config.toml"),
                        document.to_string().as_bytes(),
                    )?;
                }
                if !install {
                    update_json(&config, &command, false)?;
                }
            } else {
                update_json(&config, &command, install)?;
            }
        }
        atomic_write(&profile_file(home), &serde_json::to_vec_pretty(&profiles)?)?;
    }
    let installed = if agent == TerminalAgent::Antigravity {
        false
    } else {
        let command = relay_command(binary, agent)?;
        let toml = configured_toml(agent, &directory)?;
        toml.is_some_and(|doc| has_toml_hook(&doc, &command))
            || fs::read(&config)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                .and_then(|doc| doc["hooks"]["PermissionRequest"].as_array().cloned())
                .is_some_and(|groups| groups.iter().any(|item| installed_hook(item, &command)))
    };
    Ok(format!(
        "{}: {} ({})",
        agent.label(),
        directory.display(),
        if installed {
            "installed"
        } else if agent == TerminalAgent::Antigravity {
            "profile discovery only"
        } else {
            "not installed"
        }
    ))
}

pub fn hook_status(
    home: &Home,
    agent: TerminalAgent,
    directory: Option<&Path>,
    binary: &Path,
) -> Result<Vec<String>> {
    if directory.is_some() {
        return Ok(vec![managed_hooks(
            home, "status", agent, directory, binary,
        )?]);
    }
    let default = agent.default_directory(&std::env::home_dir().context("cannot locate home")?);
    let canonical_default = default.canonicalize().ok();
    let mut result = vec![managed_hooks(
        home,
        "status",
        agent,
        Some(&default),
        binary,
    )?];
    if let Some(profiles) = read_profiles(home)?.get(agent.label()) {
        for path in profiles
            .values()
            .filter(|path| Some(*path) != canonical_default.as_ref())
        {
            result.push(managed_hooks(home, "status", agent, Some(path), binary)?);
        }
    }
    Ok(result)
}

fn relay_command(path: &Path, agent: TerminalAgent) -> Result<String> {
    let path = path.to_str().context("unsupported executable path")?;
    ensure!(
        Path::new(path).is_absolute() && !path.chars().any(char::is_control),
        "invalid executable path"
    );
    Ok(format!(
        "'{}' hook-relay --agent {}",
        path.replace('\'', "'\\''"),
        agent.label()
    ))
}

fn installed_hook(item: &Value, command: &str) -> bool {
    item["hooks"]
        .as_array()
        .is_some_and(|hooks| hooks.iter().any(|hook| hook["command"] == command))
}

fn update_json(path: &Path, command: &str, install: bool) -> Result<()> {
    let mut root = match path.symlink_metadata() {
        Ok(meta) => {
            ensure!(
                meta.is_file() && !meta.file_type().is_symlink() && meta.len() <= 1024 * 1024,
                "unsafe hook config"
            );
            serde_json::from_slice(&fs::read(path)?)?
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if !install {
                return Ok(());
            }
            json!({})
        }
        Err(error) => return Err(error.into()),
    };
    let next = document(&mut root, command, install)?;
    if next {
        atomic_write(path, &serde_json::to_vec_pretty(&root)?)?;
    }
    Ok(())
}

fn document(root: &mut Value, command: &str, install: bool) -> Result<bool> {
    let root = root
        .as_object_mut()
        .context("invalid configuration object")?;
    let hooks = if install {
        root.entry("hooks").or_insert_with(|| json!({}))
    } else if let Some(hooks) = root.get_mut("hooks") {
        hooks
    } else {
        return Ok(false);
    };
    let hooks = hooks.as_object_mut().context("invalid hooks object")?;
    let entries = if install {
        hooks
            .entry("PermissionRequest")
            .or_insert_with(|| json!([]))
    } else if let Some(entries) = hooks.get_mut("PermissionRequest") {
        entries
    } else {
        return Ok(false);
    };
    let entries = entries
        .as_array_mut()
        .context("invalid permission hook list")?;
    if install {
        if entries.iter().any(|item| installed_hook(item, command)) {
            return Ok(false);
        }
        entries.push(
            json!({"matcher":"","hooks":[{"type":"command","command":command,"timeout":30}]}),
        );
        return Ok(true);
    }
    let mut changed = false;
    entries.retain_mut(|item| {
        let Some(hooks) = item.get_mut("hooks").and_then(Value::as_array_mut) else {
            return true;
        };
        let before = hooks.len();
        hooks.retain(|hook| hook["command"] != command);
        changed |= before != hooks.len();
        before == hooks.len() || !hooks.is_empty()
    });
    if entries.is_empty() {
        hooks.remove("PermissionRequest");
    }
    if hooks.is_empty() {
        root.remove("hooks");
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_discovery_only_exports_available_labels() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let home = Home::new(temp.path().join("kipivo"))?;
        let one = temp.path().join("codex-work");
        let two = temp.path().join("codex-personal");
        for directory in [&one, &two] {
            managed_hooks(
                &home,
                "install",
                TerminalAgent::Codex,
                Some(directory),
                Path::new("/mock/kipivo"),
            )?;
        }
        assert_eq!(
            terminal_profiles(&home)?["codex"],
            ["codex-personal", "codex-work"]
        );
        fs::remove_dir_all(&one)?;
        assert_eq!(terminal_profiles(&home)?["codex"], ["codex-personal"]);
        assert_eq!(
            profile_home(&home, TerminalAgent::Codex, "codex-personal")?,
            two.canonicalize()?
        );
        assert!(profile_home(&home, TerminalAgent::Codex, "../codex-work").is_err());
        Ok(())
    }

    #[test]
    fn preserves_existing_settings_and_is_idempotent() -> Result<()> {
        let original = json!({"unrelated":true,"hooks":{"PermissionRequest":[{"matcher":"Bash","hooks":[{"type":"command","command":"existing"}]}]}});
        let mut edited = original.clone();
        assert!(document(&mut edited, "kipivo hook-relay", true)?);
        assert!(!document(&mut edited, "kipivo hook-relay", true)?);
        assert!(document(&mut edited, "kipivo hook-relay", false)?);
        assert_eq!(edited, original);
        Ok(())
    }
}
