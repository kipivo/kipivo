use crate::catalog::{Catalog, Entry, allowed};
use crate::index::Index;
use kipivo_security::paths::{MAX_FILE_BYTES, canonical_root, resolve_inside_dir};
use std::fmt::Write as _;
use std::path::Path;
use tree_sitter::{Language, Node};

pub const DEFAULT_MAX_BYTES: usize = 8192;
pub const DEFAULT_MAX_FILES: usize = 60;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Lang {
    TypeScript,
    Tsx,
    JavaScript,
    Go,
    Rust,
    Python,
}

impl Lang {
    pub fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "ts" | "mts" | "cts" => Some(Self::TypeScript),
            "tsx" => Some(Self::Tsx),
            "js" | "mjs" | "cjs" | "jsx" => Some(Self::JavaScript),
            "go" => Some(Self::Go),
            "rs" => Some(Self::Rust),
            "py" => Some(Self::Python),
            _ => None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::TypeScript => "typescript",
            Self::Tsx => "tsx",
            Self::JavaScript => "javascript",
            Self::Go => "go",
            Self::Rust => "rust",
            Self::Python => "python",
        }
    }

    pub fn grammar(self) -> Language {
        match self {
            Self::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            Self::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
            Self::JavaScript => tree_sitter_javascript::LANGUAGE.into(),
            Self::Go => tree_sitter_go::LANGUAGE.into(),
            Self::Rust => tree_sitter_rust::LANGUAGE.into(),
            Self::Python => tree_sitter_python::LANGUAGE.into(),
        }
    }
}

pub struct Symbol {
    depth: usize,
    start_line: usize,
    end_line: usize,
    range: std::ops::Range<usize>,
    prefix: Option<&'static str>,
}

impl Symbol {
    // Only ranges are cached. Render the signature from the verified version.
    fn summary(&self, source: &str) -> String {
        let raw = source.get(self.range.clone()).unwrap_or_default();
        let sig = first_signature_line(raw);
        match self.prefix {
            Some(p) if !sig.starts_with(p) => format!("{p} {sig}"),
            _ => sig,
        }
    }
}

fn first_signature_line(raw: &str) -> String {
    let mut header = String::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !header.is_empty() {
            header.push(' ');
        }
        header.push_str(trimmed);
        if header.contains('{')
            || header.ends_with(':')
            || header.ends_with(';')
            || header.len() >= 110
        {
            break;
        }
    }
    if let Some(pos) = header.find('{') {
        header.truncate(pos);
    }
    let clean = header.trim().trim_end_matches(':').trim();
    truncate_chars(clean, 110)
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max_chars.saturating_sub(3)).collect();
    out.push_str("...");
    out
}

fn push_symbol(out: &mut Vec<Symbol>, depth: usize, node: Node, prefix: Option<&'static str>) {
    out.push(Symbol {
        depth,
        start_line: node.start_position().row + 1,
        end_line: node.end_position().row + 1,
        range: node.byte_range(),
        prefix,
    });
}

fn is_callable_var(node: Node) -> bool {
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        if child.kind() == "variable_declarator"
            && let Some(val) = child.child_by_field_name("value")
            && matches!(
                val.kind(),
                "arrow_function" | "function_expression" | "class"
            )
        {
            return true;
        }
    }
    false
}

fn collect_ts_js(node: Node, depth: usize, exported: bool, out: &mut Vec<Symbol>) {
    if depth > 96 {
        return;
    }
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        match child.kind() {
            "export_statement" => {
                collect_ts_js(child, depth, true, out);
            }
            "function_declaration" | "generator_function_declaration" => {
                push_symbol(
                    out,
                    depth,
                    child,
                    if exported { Some("export") } else { None },
                );
            }
            "interface_declaration" | "type_alias_declaration" | "enum_declaration" => {
                push_symbol(
                    out,
                    depth,
                    child,
                    if exported { Some("export") } else { None },
                );
            }
            "class_declaration" | "abstract_class_declaration" => {
                push_symbol(
                    out,
                    depth,
                    child,
                    if exported { Some("export") } else { None },
                );
                if let Some(body) = child.child_by_field_name("body") {
                    collect_ts_js(body, depth + 1, false, out);
                }
            }
            "method_definition" => {
                push_symbol(out, depth, child, None);
            }
            "lexical_declaration" | "variable_declaration"
                if exported || is_callable_var(child) =>
            {
                push_symbol(
                    out,
                    depth,
                    child,
                    if exported { Some("export") } else { None },
                );
            }
            _ => {}
        }
    }
}

fn collect_go(node: Node, out: &mut Vec<Symbol>) {
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        match child.kind() {
            "function_declaration" | "method_declaration" => {
                push_symbol(out, 0, child, None);
            }
            "type_declaration" => {
                let mut inner = child.walk();
                for spec in child.named_children(&mut inner) {
                    if spec.kind() == "type_spec" {
                        push_symbol(out, 0, spec, Some("type"));
                    }
                }
            }
            _ => {}
        }
    }
}

fn collect_rust(node: Node, depth: usize, out: &mut Vec<Symbol>) {
    if depth > 96 {
        return;
    }
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        match child.kind() {
            "function_item" | "struct_item" | "enum_item" | "trait_item" | "type_item"
            | "const_item" | "static_item" => {
                push_symbol(out, depth, child, None);
            }
            "mod_item" => {
                push_symbol(out, depth, child, None);
                if let Some(body) = child.child_by_field_name("body") {
                    collect_rust(body, depth + 1, out);
                }
            }
            "impl_item" => {
                push_symbol(out, depth, child, None);
                if let Some(body) = child.child_by_field_name("body") {
                    collect_rust(body, depth + 1, out);
                }
            }
            _ => {}
        }
    }
}

fn collect_python(node: Node, depth: usize, out: &mut Vec<Symbol>) {
    if depth > 96 {
        return;
    }
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        match child.kind() {
            "decorated_definition" => {
                collect_python(child, depth, out);
            }
            "function_definition" => {
                push_symbol(out, depth, child, None);
            }
            "class_definition" => {
                push_symbol(out, depth, child, None);
                if let Some(body) = child.child_by_field_name("body") {
                    collect_python(body, depth + 1, out);
                }
            }
            _ => {}
        }
    }
}

pub fn symbols(lang: Lang, root: Node) -> Vec<Symbol> {
    let mut symbols = Vec::new();
    match lang {
        Lang::TypeScript | Lang::Tsx | Lang::JavaScript => {
            collect_ts_js(root, 0, false, &mut symbols)
        }
        Lang::Go => collect_go(root, &mut symbols),
        Lang::Rust => collect_rust(root, 0, &mut symbols),
        Lang::Python => collect_python(root, 0, &mut symbols),
    }
    symbols
}

pub fn run_outline(args: &[String]) -> Result<String, String> {
    let mut root_raw: Option<String> = None;
    let mut target_raw: Option<String> = None;
    let mut max_bytes = DEFAULT_MAX_BYTES;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--root" => {
                i += 1;
                root_raw = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --root".to_string())?
                        .clone(),
                );
            }
            "--max-bytes" => {
                i += 1;
                max_bytes = args
                    .get(i)
                    .ok_or_else(|| "missing value for --max-bytes".to_string())?
                    .parse::<usize>()
                    .map_err(|_| "invalid --max-bytes".to_string())?
                    .clamp(512, 65536);
            }
            flag if flag.starts_with('-') => return Err(format!("unknown outline flag: {flag}")),
            value => {
                if target_raw.is_some() {
                    return Err("outline accepts exactly one file path".to_string());
                }
                target_raw = Some(value.to_string());
            }
        }
        i += 1;
    }

    let root = canonical_root(
        root_raw
            .as_deref()
            .ok_or_else(|| "missing required --root".to_string())?,
    )?;
    let rel = target_raw.ok_or_else(|| "missing target relative file path".to_string())?;
    outline(&mut Index::default(), &root, &rel, max_bytes)
}

pub fn outline(
    index: &mut Index,
    root: &Path,
    rel: &str,
    max_bytes: usize,
) -> Result<String, String> {
    let entry = Entry::resolve(root, rel).ok_or("source is unavailable")?;
    let source = entry.source(root).ok_or("source is unavailable")?;
    let line_count = source.lines().count();
    let lang = Lang::from_path(Path::new(rel)).ok_or("unsupported source language")?;
    let symbols = &index.update(&entry, &source, true)?.symbols;
    let mut out = format!("{rel} ({}, {line_count} lines)\n", lang.label());
    if symbols.is_empty() {
        out.push_str("(no top-level symbols)\n");
        return Ok(out);
    }

    let mut truncated = false;
    for sym in symbols {
        let indent = "  ".repeat(sym.depth);
        let range = if sym.start_line == sym.end_line {
            format!("L{}", sym.start_line)
        } else {
            format!("L{}-{}", sym.start_line, sym.end_line)
        };
        let line = format!("{indent}{range:<10} {}\n", sym.summary(&source));
        if out.len() + line.len() + 16 > max_bytes {
            truncated = true;
            break;
        }
        out.push_str(&line);
    }
    if truncated {
        out.push_str("[truncated]\n");
    }
    Ok(out)
}

pub fn run_map(args: &[String]) -> Result<String, String> {
    let mut root_raw: Option<String> = None;
    let mut subdir_raw: Option<String> = None;
    let mut max_files = DEFAULT_MAX_FILES;
    let mut max_bytes = DEFAULT_MAX_BYTES;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--root" => {
                i += 1;
                root_raw = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --root".to_string())?
                        .clone(),
                );
            }
            "--path" => {
                i += 1;
                subdir_raw = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --path".to_string())?
                        .clone(),
                );
            }
            "--max-files" => {
                i += 1;
                max_files = args
                    .get(i)
                    .ok_or_else(|| "missing value for --max-files".to_string())?
                    .parse::<usize>()
                    .map_err(|_| "invalid --max-files".to_string())?
                    .clamp(1, 200);
            }
            "--max-bytes" => {
                i += 1;
                max_bytes = args
                    .get(i)
                    .ok_or_else(|| "missing value for --max-bytes".to_string())?
                    .parse::<usize>()
                    .map_err(|_| "invalid --max-bytes".to_string())?
                    .clamp(512, 65536);
            }
            flag if flag.starts_with('-') => return Err(format!("unknown map flag: {flag}")),
            value => {
                if subdir_raw.is_some() {
                    return Err("map accepts at most one path".to_string());
                }
                subdir_raw = Some(value.to_string());
            }
        }
        i += 1;
    }

    let root = canonical_root(
        root_raw
            .as_deref()
            .ok_or_else(|| "missing required --root".to_string())?,
    )?;
    map(
        &mut Index::default(),
        &root,
        subdir_raw.as_deref().unwrap_or_default(),
        max_files,
        max_bytes,
    )
}

pub fn map(
    index: &mut Index,
    root: &Path,
    path: &str,
    max_files: usize,
    max_bytes: usize,
) -> Result<String, String> {
    let prefix = if path.is_empty() || path == "." {
        String::new()
    } else {
        if !allowed(path) || resolve_inside_dir(root, path)? != root.join(path) {
            return Err("invalid directory".into());
        }
        format!("{path}/")
    };
    let catalog = Catalog::scan(root, false);
    let candidates: Vec<_> = catalog
        .files
        .into_iter()
        .filter(|e| {
            e.path.starts_with(&prefix)
                && e.stamp.size <= MAX_FILE_BYTES
                && Lang::from_path(Path::new(&e.path)).is_some()
        })
        .collect();
    let total_files = candidates.len();
    let mut out = String::new();
    let mut truncated = catalog.limited || total_files > max_files;
    for entry in candidates.into_iter().take(max_files) {
        let rel = &entry.path;
        let Some(source) = entry.source(root) else {
            continue;
        };
        let Ok(file) = index.update(&entry, &source, false) else {
            truncated = true;
            continue;
        };
        let symbols = &file.symbols;
        if symbols.is_empty() {
            continue;
        }
        let mut block = format!("{rel}\n");
        for sym in symbols.iter().filter(|s| s.depth == 0).take(12) {
            let _ = writeln!(block, "  L{}: {}", sym.start_line, sym.summary(&source));
        }
        if out.len() + block.len() + 32 > max_bytes {
            truncated = true;
            break;
        }
        out.push_str(&block);
    }

    if out.is_empty() {
        return Ok("(no supported source symbols found)\n".to_string());
    }
    if truncated {
        let _ = writeln!(
            out,
            "[truncated; {total_files} supported files scanned; use find_symbol or a directory for more]"
        );
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, fs};

    fn temp_project(label: &str) -> std::path::PathBuf {
        let dir = env::temp_dir().join(format!(
            "kipivo-core-ast-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    #[test]
    fn outlines_typescript_go_rust_and_python() {
        let root = temp_project("outline");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(
            root.join("src/demo.ts"),
            "export interface User { id: string }\nexport class Store {\n  get(id: string) { return id; }\n}\nexport function greet(name: string) {\n  return name;\n}\n",
        )
        .unwrap();
        fs::write(
            root.join("src/main.go"),
            "package main\ntype Host struct{}\nfunc (h *Host) Open() error { return nil }\nfunc main() {}\n",
        )
        .unwrap();
        fs::write(
            root.join("src/lib.rs"),
            "pub struct Engine;\nimpl Engine {\n    pub fn run(&self) {}\n}\npub fn helper() -> usize { 1 }\n",
        )
        .unwrap();
        fs::write(
            root.join("src/app.py"),
            "class Runner:\n    def start(self):\n        pass\n\ndef main():\n    return 0\n",
        )
        .unwrap();

        let ts_out = run_outline(&[
            "--root".into(),
            root.to_string_lossy().into_owned(),
            "src/demo.ts".into(),
        ])
        .unwrap();
        assert!(ts_out.contains("interface User"), "{ts_out}");
        assert!(ts_out.contains("class Store"), "{ts_out}");
        assert!(ts_out.contains("get(id: string)"), "{ts_out}");
        assert!(ts_out.contains("function greet"), "{ts_out}");

        let go_out = run_outline(&[
            "--root".into(),
            root.to_string_lossy().into_owned(),
            "src/main.go".into(),
        ])
        .unwrap();
        assert!(go_out.contains("type Host"), "{go_out}");
        assert!(go_out.contains("func (h *Host) Open()"), "{go_out}");

        let rs_out = run_outline(&[
            "--root".into(),
            root.to_string_lossy().into_owned(),
            "src/lib.rs".into(),
        ])
        .unwrap();
        assert!(rs_out.contains("pub struct Engine"), "{rs_out}");
        assert!(rs_out.contains("pub fn run(&self)"), "{rs_out}");

        let py_out = run_outline(&[
            "--root".into(),
            root.to_string_lossy().into_owned(),
            "src/app.py".into(),
        ])
        .unwrap();
        assert!(py_out.contains("class Runner"), "{py_out}");
        assert!(py_out.contains("def start(self)"), "{py_out}");

        let map_out = run_map(&["--root".into(), root.to_string_lossy().into_owned()]).unwrap();
        assert!(map_out.contains("src/demo.ts"), "{map_out}");
        assert!(map_out.contains("src/main.go"), "{map_out}");
        assert!(map_out.contains("src/lib.rs"), "{map_out}");
        assert!(map_out.contains("src/app.py"), "{map_out}");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn blocks_sensitive_and_escaping_files() {
        let root = temp_project("restrict");
        fs::write(root.join(".env"), "export const SECRET = 1;\n").unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::write(
            root.join("node_modules/pkg/index.ts"),
            "export function hidden() {}\n",
        )
        .unwrap();

        assert!(
            run_outline(&[
                "--root".into(),
                root.to_string_lossy().into_owned(),
                ".env".into()
            ])
            .is_err()
        );
        assert!(
            run_outline(&[
                "--root".into(),
                root.to_string_lossy().into_owned(),
                "../outside.ts".into()
            ])
            .is_err()
        );
        let map_out = run_map(&["--root".into(), root.to_string_lossy().into_owned()]).unwrap();
        assert!(!map_out.contains("hidden"), "{map_out}");

        let _ = fs::remove_dir_all(&root);
    }
}
