//! Queries return candidate coordinates, never file bodies. The host checks the
//! current file and digest before showing a line or adding it to a model turn.
use std::collections::HashSet;
use std::path::Path;

use grep_matcher::Matcher;

use serde::{Deserialize, Serialize};

use crate::catalog::{Catalog, MAX_ENTRIES, allowed};
use crate::index::Index;
mod batch;
mod text;

pub(crate) const PAGE_SIZE: usize = 100;

pub(crate) fn is_lookup(op: &str) -> bool {
    matches!(
        op,
        "find_symbol" | "find_definition" | "find_references" | "find_callers" | "find_imports"
    )
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Query {
    pub query: String,
    pub mode: String,
    pub scope: String,
    pub path: String,
    pub offset: usize,
    pub terms: Vec<String>,
    pub budget: usize,
}

impl Query {
    pub(crate) fn valid(&self, op: &str) -> bool {
        if self.offset >= MAX_ENTRIES
            || self.query.len() > 2048
            || self.query.contains(['\0', '\r', '\n', '\x1e'])
            || (!self.path.is_empty() && !allowed(&self.path))
        {
            return false;
        }
        if op != "project_context" && (self.budget != 0 || !self.terms.is_empty()) {
            return false;
        }
        if !matches!(op, "files" | "search") && (!self.mode.is_empty() || !self.scope.is_empty()) {
            return false;
        }
        match op {
            "files" | "search" => {
                self.path.is_empty()
                    && matches!(self.scope.as_str(), "visible" | "project" | "agent")
                    && if op == "files" {
                        self.mode.is_empty()
                    } else {
                        !self.query.is_empty()
                            && matches!(
                                self.mode.as_str(),
                                "literal" | "literal-i" | "regex" | "regex-i"
                            )
                    }
            }
            _ if is_lookup(op) => {
                self.query.len() <= 512
                    && (!self.query.trim().is_empty()
                        || op == "find_imports" && !self.path.is_empty())
            }
            "project_context" => {
                self.offset == 0
                    && (512..=12288).contains(&self.budget)
                    && self.terms.len() <= 24
                    && self
                        .terms
                        .iter()
                        .all(|s| !s.is_empty() && s.len() <= 96 && !s.chars().any(char::is_control))
                    && (!self.query.trim().is_empty()
                        || !self.terms.is_empty()
                        || !self.path.is_empty())
            }
            _ => false,
        }
    }
}

#[derive(Default, Serialize)]
pub struct Hit {
    pub path: String,
    pub line: usize,
    // Zero-based UTF-8 byte position, used to center a bounded preview even
    // when a regular expression first matches near the end of a long line.
    #[serde(skip_serializing_if = "zero")]
    pub column: usize,
    pub end: usize,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caller: Option<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub digest: String,
}

fn zero(value: &usize) -> bool {
    *value == 0
}

#[derive(Default, Serialize)]
pub struct Page {
    pub hits: Vec<Hit>,
    pub limited: bool,
    pub more: bool,
}

impl Page {
    pub fn ranked(
        hits: impl Iterator<Item = Hit>,
        offset: usize,
        limit: usize,
        limited: bool,
    ) -> Self {
        let limit = limit.min(MAX_ENTRIES - offset);
        let mut hits: Vec<_> = hits.skip(offset).take(limit + 1).collect();
        let overflow = hits.len() > limit;
        let more = overflow && offset + limit < MAX_ENTRIES;
        hits.truncate(limit);
        Self {
            hits,
            limited: limited || overflow && !more,
            more,
        }
    }
}

pub fn execute(
    index: &mut Index,
    root: &Path,
    op: &str,
    input: &str,
    changed_paths: impl FnOnce() -> HashSet<String>,
) -> Result<Vec<u8>, String> {
    if matches!(op, "list_directory" | "recent_files") {
        return crate::catalog::browse::execute(root, op, input);
    }
    if op == "batch_lookup" {
        return batch::lookups(index, root, input);
    }
    if op == "search_many" {
        return batch::searches(root, input);
    }
    let q: Query = serde_json::from_str(input).map_err(|_| "invalid query")?;
    if !q.valid(op) {
        return Err("invalid query".into());
    }
    let result = match op {
        "files" => names(root, &q)?,
        "search" => {
            let patterns = [text::matcher(&q.query, &q.mode)?];
            text::scan(root, &patterns, &q.scope, q.offset, PAGE_SIZE)?.remove(0)
        }
        "project_context" => {
            index.refresh(root, "");
            crate::context::select(root, index, &q, &changed_paths())
        }
        _ => {
            index.refresh(root, &q.path);
            index.lookup(op, &q, PAGE_SIZE)
        }
    };
    serde_json::to_vec(&result).map_err(|_| "cannot encode results".into())
}

fn names(root: &Path, q: &Query) -> Result<Page, String> {
    let mut catalog = Catalog::scan(root, q.scope == "visible");
    if !q.query.is_empty() {
        let pattern = text::matcher(&q.query, "literal-i")?;
        catalog
            .files
            .retain(|file| pattern.is_match(file.path.as_bytes()).unwrap_or(false));
        // Preserve lexical order within each rank. Use the same Unicode
        // folding for inclusion and ranking as for content searches.
        catalog.files.sort_by_cached_key(|e| {
            let leaf = e.path.rsplit('/').next().unwrap_or_default();
            match pattern.find(leaf.as_bytes()).ok().flatten() {
                Some(m) if m.start() == 0 && m.end() == leaf.len() => 0,
                Some(m) if m.start() == 0 => 1,
                _ => 2,
            }
        });
    }
    Ok(Page::ranked(
        catalog.files.into_iter().map(|e| Hit {
            path: e.path,
            kind: "file",
            ..Default::default()
        }),
        q.offset,
        PAGE_SIZE,
        catalog.limited,
    ))
}
