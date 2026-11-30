use super::TerminalAgent;
use anyhow::{Context, Result, ensure};
use std::{fs, path::Path};
use toml_edit::{ArrayOfTables, DocumentMut, Item, Table, value};

pub(super) fn has_toml_hook(doc: &DocumentMut, command: &str) -> bool {
    toml_groups(doc).is_some_and(|groups| {
        groups.iter().any(|group| {
            toml_commands(group)
                .is_some_and(|entries| entries.iter().any(|entry| toml_hook(entry, command)))
        })
    })
}

pub(super) fn configured_toml(
    agent: TerminalAgent,
    directory: &Path,
) -> Result<Option<DocumentMut>> {
    if agent != TerminalAgent::Codex {
        return Ok(None);
    }
    let path = directory.join("config.toml");
    let metadata = match path.symlink_metadata() {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    // Keep symlinked user configurations untouched by installing into hooks.json.
    if metadata.file_type().is_symlink() {
        return Ok(None);
    }
    ensure!(
        metadata.is_file() && metadata.len() <= 1024 * 1024,
        "unsafe hook configuration"
    );
    let document = fs::read_to_string(path)?.parse::<DocumentMut>()?;
    Ok(document.get("hooks").is_some().then_some(document))
}

fn toml_groups(doc: &DocumentMut) -> Option<&ArrayOfTables> {
    doc.get("hooks")?
        .as_table()?
        .get("PermissionRequest")?
        .as_array_of_tables()
}

fn toml_commands(group: &Table) -> Option<&ArrayOfTables> {
    group.get("hooks")?.as_array_of_tables()
}

fn toml_hook(entry: &Table, command: &str) -> bool {
    entry.get("command").and_then(Item::as_str) == Some(command)
}

pub(super) fn edit_toml(doc: &mut DocumentMut, command: &str, install: bool) -> Result<bool> {
    let hooks = doc
        .get_mut("hooks")
        .and_then(Item::as_table_mut)
        .context("invalid [hooks] table")?;
    let group_item = if install {
        hooks
            .entry("PermissionRequest")
            .or_insert(Item::ArrayOfTables(ArrayOfTables::new()))
    } else if let Some(item) = hooks.get_mut("PermissionRequest") {
        item
    } else {
        return Ok(false);
    };
    let groups = group_item
        .as_array_of_tables_mut()
        .context("invalid permission hooks array")?;
    if install {
        if groups.iter().any(|group| {
            toml_commands(group)
                .is_some_and(|entries| entries.iter().any(|entry| toml_hook(entry, command)))
        }) {
            return Ok(false);
        }
        let mut entry = Table::new();
        entry.insert("type", value("command"));
        entry.insert("command", value(command));
        entry.insert("timeout", value(30));
        let mut entries = ArrayOfTables::new();
        entries.push(entry);
        let mut group = Table::new();
        group.insert("matcher", value(""));
        group.insert("hooks", Item::ArrayOfTables(entries));
        groups.push(group);
        return Ok(true);
    }
    let mut changed = false;
    for index in (0..groups.len()).rev() {
        let Some(entries) = groups
            .get_mut(index)
            .and_then(|group| group.get_mut("hooks"))
            .and_then(Item::as_array_of_tables_mut)
        else {
            continue;
        };
        let before = entries.len();
        entries.retain(|entry| !toml_hook(entry, command));
        if entries.len() != before {
            changed = true;
            if entries.is_empty() {
                groups.remove(index);
            }
        }
    }
    if groups.is_empty() && changed {
        hooks.remove("PermissionRequest");
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toml_hook_is_idempotent_and_restores_tables_and_comments() -> Result<()> {
        let original = "# user configuration
model = 'example'

[hooks]

[[hooks.PermissionRequest]]
matcher = 'command'

[[hooks.PermissionRequest.hooks]]
type = 'command'
command = 'existing'
";
        let mut edited: DocumentMut = original.parse()?;
        assert!(edit_toml(&mut edited, "kipivo hook-relay", true)?);
        assert!(!edit_toml(&mut edited, "kipivo hook-relay", true)?);
        assert!(edit_toml(&mut edited, "kipivo hook-relay", false)?);
        assert_eq!(edited.to_string(), original);
        Ok(())
    }
}
