//! Ordered project-wide batches. Validate every item before touching the
//! project. Neither schema accepts paths, scopes or other reader operations.
use super::{PAGE_SIZE, Page, Query, is_lookup, text};
use crate::index::Index;
use serde::{Deserialize, Serialize};
use std::path::Path;

const MAX_LOOKUPS: usize = 16;
const MAX_PATTERNS: usize = 5;
const PATTERN_HITS: usize = 25;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request<Q> {
    queries: Vec<Q>,
}

fn decode<Q: serde::de::DeserializeOwned>(input: &str, limit: usize) -> Result<Vec<Q>, String> {
    let Request { queries } =
        serde_json::from_str::<Request<Q>>(input).map_err(|_| "invalid batch")?;
    if !(1..=limit).contains(&queries.len()) {
        return Err("invalid batch size".into());
    }
    Ok(queries)
}

fn encode_pages(pages: impl Iterator<Item = Page>) -> Result<Vec<u8>, String> {
    #[derive(Serialize)]
    struct Answer {
        position: usize,
        page: Page,
    }

    let answers: Vec<_> = pages
        .enumerate()
        .map(|(i, page)| Answer {
            position: i + 1,
            page,
        })
        .collect();
    let bytes = serde_json::to_vec(&answers).map_err(|_| "cannot encode batch")?;
    if bytes.len() > 512 << 10 {
        return Err("batch too large".into());
    }
    Ok(bytes)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lookup {
    op: String,
    query: String,
    #[serde(default)]
    offset: usize,
}

pub(super) fn lookups(index: &mut Index, root: &Path, input: &str) -> Result<Vec<u8>, String> {
    let queries = decode::<Lookup>(input, MAX_LOOKUPS)?;
    // Validate the complete request before touching the project. Construct
    // normal queries so both routes use the same name and offset rules.
    let mut checked = Vec::with_capacity(queries.len());
    for item in queries {
        let q = Query {
            query: item.query,
            offset: item.offset,
            ..Query::default()
        };
        if !is_lookup(&item.op) || !q.valid(&item.op) {
            return Err("invalid lookup".into());
        }
        checked.push((item.op, q));
    }
    index.refresh(root, "");
    let share = PAGE_SIZE / checked.len();
    encode_pages(checked.iter().map(|(op, q)| index.lookup(op, q, share)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Pattern {
    pattern: String,
    #[serde(default)]
    regex: bool,
    #[serde(default)]
    ignore_case: bool,
}

pub(super) fn searches(root: &Path, input: &str) -> Result<Vec<u8>, String> {
    let queries = decode::<Pattern>(input, MAX_PATTERNS)?;
    let mut patterns = Vec::with_capacity(queries.len());
    for item in queries {
        let mode = match (item.regex, item.ignore_case) {
            (true, true) => "regex-i",
            (true, false) => "regex",
            (false, true) => "literal-i",
            _ => "literal",
        };
        let q = Query {
            query: item.pattern,
            mode: mode.into(),
            scope: "agent".into(),
            ..Default::default()
        };
        if !q.valid("search") {
            return Err("invalid search".into());
        }
        patterns.push(text::matcher(&q.query, mode)?);
    }
    encode_pages(text::scan(root, &patterns, "agent", 0, PATTERN_HITS)?.into_iter())
}
