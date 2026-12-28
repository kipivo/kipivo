use super::{
    Index,
    facts::{Fact, Role},
};
use crate::search::{Hit, Page, Query};

impl Index {
    pub fn lookup(&self, op: &str, query: &Query, limit: usize) -> Page {
        let name = query.query.trim();
        let folded = name.to_lowercase();
        let mut found: Vec<(u8, &String, &Fact)> = Vec::new();
        for (path, file) in &self.files {
            if !query.path.is_empty() && path != &query.path {
                continue;
            }
            for fact in &file.facts.items {
                let eligible = match op {
                    "find_definition" | "find_symbol" => fact.role == Role::Definition,
                    "find_references" => matches!(fact.role, Role::Reference | Role::Call),
                    "find_callers" => fact.role == Role::Call,
                    "find_imports" => fact.role == Role::Import,
                    _ => false,
                };
                if !eligible {
                    continue;
                }
                let rank = if fact.name == name {
                    0
                } else if matches!(op, "find_symbol" | "find_imports") {
                    let text = fact.name.to_lowercase();
                    if text == folded {
                        1
                    } else if text.starts_with(&folded) {
                        2
                    } else if text.contains(&folded) {
                        3
                    } else {
                        continue;
                    }
                } else {
                    continue;
                };
                // Keep distinct callers on the same physical line.
                if let Some((_, p, prior)) = found.last()
                    && *p == path
                    && prior.line == fact.line
                    && prior.name == fact.name
                    && prior.caller == fact.caller
                    && prior.role == fact.role
                {
                    continue;
                }
                found.push((rank, path, fact));
            }
        }
        found.sort_by_key(|(rank, ..)| *rank);
        Page::ranked(
            found.into_iter().map(|(_, path, fact)| Hit {
                path: path.clone(),
                line: fact.line,
                end: fact.end,
                column: 0,
                name: fact.name.clone(),
                caller: fact.caller.clone(),
                kind: match fact.role {
                    Role::Definition => "definition",
                    Role::Reference => "reference",
                    Role::Call => "call",
                    Role::Import => "import",
                },
                digest: self.files[path].digest.clone(),
            }),
            query.offset,
            limit,
            self.limited,
        )
    }
}
