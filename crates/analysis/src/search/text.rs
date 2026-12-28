//! Plain and regex text matching share one ordered file stream.
use super::{Hit, Page};
use crate::catalog::{Catalog, Entry, MAX_ENTRIES, MAX_SCAN_BYTES, digest, read_ordered};
use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use kipivo_security::paths::MAX_FILE_BYTES;
use std::path::Path;

pub(super) fn matcher(query: &str, mode: &str) -> Result<RegexMatcher, String> {
    RegexMatcherBuilder::new()
        .fixed_strings(mode.starts_with("literal"))
        .case_insensitive(mode.ends_with("-i"))
        .unicode(true)
        .size_limit(1 << 20)
        .dfa_size_limit(2 << 20)
        .line_terminator(Some(b'\n'))
        .ban_byte(Some(b'\0'))
        .build(query)
        .map_err(|_| "invalid search pattern".into())
}

struct Matches<'a> {
    pattern: &'a RegexMatcher,
    skip: usize,
    max_hits: usize,
    page: Page,
    done: bool,
}

impl Matches<'_> {
    fn consider(
        &mut self,
        line: &str,
        limit: usize,
        hit: impl FnOnce(usize) -> Hit,
    ) -> Result<(), String> {
        let Some(found) = self
            .pattern
            .find(line.as_bytes())
            .map_err(|_| "match failed")?
        else {
            return Ok(());
        };
        if self.skip > 0 {
            self.skip -= 1;
        } else if self.page.hits.len() == self.max_hits {
            self.done = true;
            self.page.limited = true;
        } else if self.page.hits.len() == limit {
            self.done = true;
            self.page.more = true;
        } else {
            self.page.hits.push(hit(found.start()));
        }
        Ok(())
    }
}

fn candidates(catalog: &Catalog, max_size: u64) -> (Vec<&Entry>, bool) {
    let mut remaining = MAX_SCAN_BYTES;
    let mut pending = Vec::new();
    for entry in &catalog.files {
        if entry.stamp.size > max_size {
            continue;
        }
        if entry.stamp.size > remaining {
            return (pending, true);
        }
        remaining -= entry.stamp.size;
        pending.push(entry);
    }
    (pending, catalog.limited)
}

// Compile every matcher before traversing. One catalog, byte budget, ordered
// stream of sources and digest per matching file serve all the result pages.
pub(super) fn scan(
    root: &Path,
    patterns: &[RegexMatcher],
    scope: &str,
    offset: usize,
    limit: usize,
) -> Result<Vec<Page>, String> {
    let catalog = Catalog::scan(root, scope == "visible");
    let agent = scope == "agent";
    let (pending, limited) = candidates(&catalog, if agent { MAX_FILE_BYTES } else { 256 << 10 });
    let mut cursors: Vec<_> = patterns
        .iter()
        .map(|pattern| Matches {
            pattern,
            skip: offset,
            max_hits: MAX_ENTRIES - offset,
            page: Page {
                limited,
                ..Default::default()
            },
            done: false,
        })
        .collect();
    read_ordered(root, &pending, |sources| {
        let mut active = cursors.len();
        'files: for (entry, text) in sources {
            let Some(text) = text else { continue };
            if !agent && text.split('\n').count() > 3501 {
                continue;
            }
            let mut hash = None;
            // Match logical LF/CRLF lines while hashing the untouched source.
            for (i, line) in text.lines().enumerate() {
                for cursor in cursors.iter_mut().filter(|c| !c.done) {
                    cursor.consider(line, limit, |column| Hit {
                        path: entry.path.clone(),
                        line: i + 1,
                        column,
                        end: i + 1,
                        kind: "match",
                        digest: hash.get_or_insert_with(|| digest(&text)).clone(),
                        ..Default::default()
                    })?;
                    if cursor.done {
                        active -= 1;
                        if active == 0 {
                            break 'files;
                        }
                    }
                }
            }
        }
        Ok(cursors.into_iter().map(|c| c.page).collect())
    })
}
