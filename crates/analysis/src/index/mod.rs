//! Per-reader metadata. Reconcile the directory and ignore rules at every
//! request. A lookup batch shares one refresh. Only new or changed files
//! incur another Tree-sitter parse.
pub mod facts;
mod lookup;

#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use tree_sitter::Parser;

use crate::catalog::{Catalog, Entry, MAX_SCAN_BYTES, Stamp, digest, read_ordered};
use crate::structure::{Lang, Symbol, symbols};
use facts::Facts;
use kipivo_security::paths::MAX_FILE_BYTES;

const MAX_FACTS: usize = 250_000;

pub struct Indexed {
    stamp: Stamp,
    pub digest: String,
    pub symbols: Vec<Symbol>,
    pub facts: Facts,
}

impl Indexed {
    fn cost(&self) -> usize {
        self.facts.items.len() + self.symbols.len() + 1
    }
}

#[derive(Default)]
pub struct Index {
    pub files: BTreeMap<String, Indexed>,
    parsers: HashMap<Lang, Parser>,
    pub limited: bool,
    count: usize,
    #[cfg(test)]
    pub parses: usize,
    #[cfg(test)]
    pub refreshes: usize,
}

impl Index {
    // A project scan stops adding entries at the cap. A single-file request
    // can evict cached neighbors instead of making the requested file unusable.
    fn make_room(&mut self, cost: usize, focused: bool) -> bool {
        if cost > MAX_FACTS {
            return false;
        }
        while self.count + cost > MAX_FACTS {
            if !focused {
                return false;
            }
            let Some((_, file)) = self.files.pop_last() else {
                return false;
            };
            self.count -= file.cost();
        }
        true
    }

    pub fn update(&mut self, entry: &Entry, text: &str, focused: bool) -> Result<&Indexed, String> {
        let path = &entry.path;
        let hash = digest(text);
        if !self.files.get(path).is_some_and(|old| old.digest == hash) {
            let lang = Lang::from_path(Path::new(path)).ok_or("unsupported source language")?;
            // Bind each grammar once per reader and reuse its parser.
            let parser = match self.parsers.entry(lang) {
                std::collections::hash_map::Entry::Occupied(parser) => parser.into_mut(),
                std::collections::hash_map::Entry::Vacant(slot) => {
                    let mut parser = Parser::new();
                    parser
                        .set_language(&lang.grammar())
                        .map_err(|_| "unsupported grammar")?;
                    slot.insert(parser)
                }
            };
            parser.reset();
            let tree = parser
                .parse(text, None)
                .ok_or("failed to parse source file")?;
            #[cfg(test)]
            {
                self.parses += 1;
            }
            let new = Indexed {
                stamp: entry.stamp,
                digest: hash,
                symbols: symbols(lang, tree.root_node()),
                facts: Facts::collect(tree.root_node(), text),
            };
            if let Some(previous) = self.files.remove(path) {
                self.count -= previous.cost();
            }
            if !self.make_room(new.cost(), focused) {
                self.limited = true;
                return Err("project index limit reached".into());
            }
            self.count += new.cost();
            self.files.insert(path.clone(), new);
        }
        let file = self.files.get_mut(path).ok_or("unavailable source")?;
        file.stamp = entry.stamp;
        self.limited |= file.facts.limited;
        Ok(file)
    }

    pub fn refresh(&mut self, root: &Path, scope: &str) {
        #[cfg(test)]
        {
            self.refreshes += 1;
        }
        let mut catalog = Catalog::scan(root, false);
        self.limited = catalog.limited;
        catalog.files.retain(|e| {
            e.stamp.size <= MAX_FILE_BYTES && Lang::from_path(Path::new(&e.path)).is_some()
        });
        self.files
            .retain(|path, _| catalog.files.binary_search_by(|e| e.path.cmp(path)).is_ok());
        self.count = self.files.values().map(Indexed::cost).sum();
        let mut remaining = MAX_SCAN_BYTES;
        let mut pending = Vec::new();
        for e in &catalog.files {
            if !scope.is_empty() && scope != e.path {
                continue;
            }
            // On Unix the device, inode and nanosecond ctime also cover
            // replacements with identical sizes and preserved mtimes.
            #[cfg(unix)]
            if let Some(file) = self.files.get(&e.path)
                && file.stamp == e.stamp
            {
                self.limited |= file.facts.limited;
                continue;
            }
            if e.stamp.size <= remaining {
                remaining -= e.stamp.size;
                pending.push(e);
            } else {
                self.limited = true;
                self.forget(&e.path);
            }
        }
        read_ordered(root, &pending, |sources| {
            for (e, text) in sources {
                if let Some(text) = text {
                    if self.update(e, &text, !scope.is_empty()).is_ok() {
                        continue;
                    }
                    self.limited = true;
                }
                self.forget(&e.path);
            }
        });
    }

    fn forget(&mut self, path: &str) {
        if let Some(old) = self.files.remove(path) {
            self.count -= old.cost();
        }
    }
}
