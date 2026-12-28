//! Rank code locally. Return a plan of verified line ranges rather than
//! forwarding snippets, model messages, account data or unrestricted paths.
use std::collections::HashSet;
use std::path::Path;

use crate::catalog::{Entry, digest};
use crate::index::{Index, Indexed, facts::Role};
use crate::search::{Hit, Page, Query};

const FRAGMENTS: usize = 8;
const MAX_LINES: usize = 18;

#[derive(Default)]
struct Rank {
    score: usize,
    start: usize,
    end: usize,
    reason: &'static str,
}

fn terms(q: &Query) -> HashSet<String> {
    q.query
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .chain(q.terms.iter().map(String::as_str))
        .filter(|s| s.len() <= 96 && s.chars().count() >= 2)
        .map(str::to_lowercase)
        .filter(|s| {
            !matches!(
                s.as_str(),
                "the"
                    | "and"
                    | "for"
                    | "how"
                    | "what"
                    | "this"
                    | "that"
                    | "why"
                    | "find"
                    | "where"
                    | "with"
                    | "from"
                    | "please"
            )
        })
        .take(32)
        .collect()
}

fn rank(file: &Indexed, path: &str, current: bool, dirty: bool, terms: &HashSet<String>) -> Rank {
    let lower = path.to_lowercase();
    let mut rank = Rank::default();
    let mut best = 0;
    let mut prior = 0;
    let mut extra = 0;
    for fact in &file.facts.items {
        let name = fact.name.to_lowercase();
        let score = if terms.contains(&name) {
            if fact.role == Role::Definition {
                140
            } else {
                85
            }
        } else if terms.iter().any(|t| t.len() >= 3 && name.contains(t)) {
            if fact.role == Role::Definition {
                70
            } else {
                45
            }
        } else if fact.role == Role::Definition {
            1
        } else {
            0
        };
        if score > best {
            best = score;
            rank.start = fact.line;
            rank.end = fact.end;
        }
        if score > 1 && prior != fact.line {
            prior = fact.line;
            extra += 1;
        }
    }
    let named = terms.iter().any(|t| lower.contains(t));
    rank.score = if best > 1 { best } else { 0 }
        + extra.min(6) * 5
        + usize::from(named) * 50
        + usize::from(current) * 100
        + usize::from(dirty) * 24;
    rank.reason = if current {
        "current"
    } else if best > 1 {
        "symbol"
    } else if named {
        "filename"
    } else {
        "changed"
    };
    rank
}

fn stem(s: &str) -> &str {
    let leaf = s.rsplit('/').next().unwrap_or(s);
    leaf.rsplit_once('.').map_or(leaf, |(base, _)| base)
}

// Resolve one hop of local import names. A bare module or a package path
// is only a ranking hint, never a path to open on the filesystem.
fn related(
    path: &str,
    file: &Indexed,
    from: &HashSet<String>,
    imports: &HashSet<String>,
    calls: &HashSet<String>,
) -> bool {
    let dir = path.rsplit_once('/').map_or("", |(dir, _)| dir);
    imports.contains(stem(path))
        || imports.contains(dir.rsplit('/').next().unwrap_or_default())
        || file.facts.items.iter().any(|f| match f.role {
            Role::Definition => calls.contains(&f.name),
            Role::Import => from.contains(stem(&f.name)),
            _ => false,
        })
}

pub fn select(root: &Path, index: &Index, q: &Query, dirty: &HashSet<String>) -> Page {
    let terms = terms(q);
    let mut ranked: Vec<_> = index
        .files
        .iter()
        .map(|(path, file)| {
            (
                path,
                file,
                rank(file, path, path == &q.path, dirty.contains(path), &terms),
            )
        })
        .collect();
    ranked.sort_by_key(|(_, _, r)| std::cmp::Reverse(r.score));
    let mut from = HashSet::new();
    let mut imports = HashSet::new();
    let mut calls = HashSet::new();
    // An unrelated dirty file is not a seed for expanding dependencies.
    for (path, file, _) in ranked
        .iter()
        .filter(|(_, _, r)| r.score > 0 && r.reason != "changed")
        .take(3)
    {
        from.insert(stem(path).to_owned());
        for fact in &file.facts.items {
            if fact.role == Role::Import {
                imports.insert(stem(&fact.name).to_owned());
                imports.extend(
                    fact.name
                        .split("::")
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned),
                );
                if fact.name.contains('.') && !fact.name.contains('/') {
                    imports.extend(fact.name.split('.').map(str::to_owned));
                }
            } else if fact.role == Role::Call {
                calls.insert(fact.name.clone());
            }
        }
    }
    for (path, file, rank) in &mut ranked {
        if !from.contains(stem(path)) && related(path, file, &from, &imports, &calls) {
            if rank.score <= 24 {
                rank.reason = "dependency";
            }
            rank.score += 38;
        }
    }
    ranked.sort_by_key(|(_, _, r)| std::cmp::Reverse(r.score));
    let mut page = Page {
        limited: index.limited,
        ..Page::default()
    };
    let mut remaining = q.budget;
    for (path, file, rank) in ranked.into_iter().filter(|(_, _, r)| r.score > 0).take(32) {
        if page.hits.len() == FRAGMENTS || remaining < 64 {
            page.limited = true;
            break;
        }
        let Some(text) = Entry::resolve(root, path).and_then(|e| e.source(root)) else {
            continue;
        };
        if digest(&text) != file.digest {
            page.limited = true;
            continue;
        }
        let start = if rank.end <= rank.start {
            rank.start.saturating_sub(2)
        } else {
            rank.start
        }
        .max(1);
        let mut cost = path.len() + 48;
        let mut end = start - 1;
        for line in text.lines().skip(start - 1).take(MAX_LINES) {
            if cost + line.len() + 1 > remaining {
                break;
            }
            cost += line.len() + 1;
            end += 1;
            if end >= rank.end.max(start + 4) {
                break;
            }
        }
        if end < rank.start.max(1) {
            page.limited = true;
            continue;
        }
        remaining -= cost;
        page.hits.push(Hit {
            path: path.clone(),
            line: start,
            end,
            digest: file.digest.clone(),
            kind: rank.reason,
            ..Hit::default()
        });
    }
    page
}
