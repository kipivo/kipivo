//! The process and bounded symbol metadata belong to one canonical root.
//! Repository handles, file text and parser trees are request-local.
use std::io;

use kipivo_analysis::Project;
use kipivo_git::{Git, Query};
use kipivo_security::paths;

use crate::protocol;

pub fn serve(args: &[String]) -> Result<(), String> {
    let [flag, root] = args else {
        return Err("missing reader root".into());
    };
    if flag != "--root" {
        return Err("invalid reader root".into());
    }
    let root = paths::canonical_root(root)?;
    let git = Git::new(root.to_str().ok_or("invalid root")?)?;
    let mut project = Project::new(&root);
    protocol::exchange(
        &mut io::stdin().lock(),
        &mut io::stdout().lock(),
        |op, target| query(&git, &mut project, op, target),
    )
    .map_err(|_| "reader stream closed".into())
}

pub(crate) fn query(
    git: &Git<'_>,
    project: &mut Project,
    op: &str,
    target: &str,
) -> Result<Vec<u8>, String> {
    if matches!(
        op,
        "search"
            | "search_many"
            | "list_directory"
            | "recent_files"
            | "files"
            | "find_symbol"
            | "find_definition"
            | "find_references"
            | "find_callers"
            | "find_imports"
            | "batch_lookup"
            | "project_context"
    ) {
        // Plain folders support the same queries without Git ranking hints.
        return project.query(op, target, || git.changed_paths().unwrap_or_default());
    }
    if target.len() > 1024
        || target.starts_with(['-', '/'])
        || target.contains(['\0', '\\', ':'])
        || target.split('/').any(|s| matches!(s, ".." | "."))
    {
        return Err("invalid path".into());
    }
    let request = match (op, target) {
        ("git-view", "") => Query::View,
        ("git-summary", "") => Query::Summary,
        ("git-status", "") => Query::Status,
        ("git-log", "") => Query::Log,
        ("git-commit", id) => Query::Commit(id),
        ("outline", path) if !path.is_empty() => {
            return project.outline(path).map(String::into_bytes);
        }
        ("map", path) => return project.map(path).map(String::into_bytes),
        _ => return Err("unknown read".into()),
    };
    git.query(request).map_err(String::from)
}
