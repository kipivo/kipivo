//! Cargo checks crate dependencies. These tests cover the production modules inside the host.
use std::{collections::BTreeSet, fs, path::Path};
use syn::{
    Attribute, Item, UseTree,
    visit::{self, Visit},
};

#[derive(Clone, Copy)]
enum Layer {
    Account,
    Chat,
    PrivateFs,
    Session,
    Terminal,
}

struct Boundary {
    layer: Layer,
    violations: BTreeSet<String>,
}

impl Boundary {
    fn check(&mut self, path: &str) {
        let mut parts = path
            .split("::")
            .filter(|part| !matches!(*part, "super" | "self" | "crate"));
        let root = parts.next().unwrap_or_default();
        let forbidden = match self.layer {
            Layer::Account => matches!(
                root,
                "chat"
                    | "terminal"
                    | "kipivo_agent"
                    | "reqwest"
                    | "open"
                    | "tauri_plugin_opener"
                    | "webview"
                    | "*"
            ),
            Layer::Chat => {
                matches!(root, "account" | "terminal" | "*")
                    || (root == "kipivo_agent" && matches!(parts.next(), Some("pty" | "*")))
            }
            Layer::PrivateFs => matches!(
                root,
                "account" | "chat" | "terminal" | "webview" | "tauri" | "kipivo_agent" | "*"
            ),
            Layer::Terminal => {
                matches!(root, "account" | "*" | "tauri_plugin_dialog")
                    || (root == "chat" && path != "crate::chat::workspace")
                    || (root == "kipivo_agent" && parts.next() != Some("pty"))
                    || path.starts_with("std::process::")
                    || path.starts_with("tokio::process::")
            }
            Layer::Session => {
                matches!(
                    root,
                    "account"
                        | "terminal"
                        | "tauri"
                        | "Chat"
                        | "Codex"
                        | "Kipivo"
                        | "Pi"
                        | "External"
                        | "reqwest"
                        | "keyring_core"
                        | "*"
                ) || root.starts_with("tauri_plugin_")
                    || (root == "chat" && !path.starts_with("crate::chat::session::"))
                    || matches!(path, "kipivo_agent::*" | "super::scratch_folder")
                    || path.starts_with("std::process::")
                    || path.starts_with("tokio::process::")
                    || parts
                        .any(|part| matches!(part, "Codex" | "Kipivo" | "Pi" | "External" | "pty"))
            }
        };
        if forbidden {
            self.violations.insert(path.into());
        }
    }

    fn import(&mut self, prefix: &str, tree: &UseTree) {
        match tree {
            UseTree::Path(path) => self.import(&format!("{prefix}{}::", path.ident), &path.tree),
            UseTree::Name(name) => self.check(&format!("{prefix}{}", name.ident)),
            UseTree::Rename(alias) => self.check(&format!("{prefix}{}", alias.ident)),
            UseTree::Glob(_) => self.check(&format!("{prefix}*")),
            UseTree::Group(group) => {
                for item in &group.items {
                    self.import(prefix, item);
                }
            }
        }
    }

    fn inspect(layer: Layer, source: &str) -> BTreeSet<String> {
        let mut boundary = Self {
            layer,
            violations: BTreeSet::new(),
        };
        boundary.visit_file(&syn::parse_file(source).unwrap());
        boundary.violations
    }
}

fn test_only(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|attr| {
        attr.path().is_ident("cfg")
            && attr
                .parse_args::<syn::Path>()
                .is_ok_and(|p| p.is_ident("test"))
    })
}

impl<'ast> Visit<'ast> for Boundary {
    fn visit_item(&mut self, item: &'ast Item) {
        let attrs = match item {
            Item::Mod(item) => &item.attrs,
            Item::Use(item) => &item.attrs,
            Item::Fn(item) => &item.attrs,
            Item::Impl(item) => &item.attrs,
            _ => return visit::visit_item(self, item),
        };
        if !test_only(attrs) {
            visit::visit_item(self, item);
        }
    }

    fn visit_item_use(&mut self, item: &'ast syn::ItemUse) {
        self.import("", &item.tree);
    }

    fn visit_path(&mut self, path: &'ast syn::Path) {
        if path.segments.len() > 1 {
            let names: Vec<_> = path
                .segments
                .iter()
                .map(|segment| segment.ident.to_string())
                .collect();
            self.check(&names.join("::"));
        }
        visit::visit_path(self, path);
    }
}

fn check_sources(path: &Path, layer: Layer) {
    if path.is_dir() {
        for entry in fs::read_dir(path).unwrap() {
            let child = entry.unwrap().path();
            if child.file_stem().is_some_and(|name| name == "tests") {
                continue;
            }
            let layer = if matches!(layer, Layer::Chat)
                && child.file_stem().is_some_and(|name| name == "session")
            {
                Layer::Session
            } else {
                layer
            };
            check_sources(&child, layer);
        }
    } else if path.extension().is_some_and(|ext| ext == "rs") {
        let problems = Boundary::inspect(layer, &fs::read_to_string(path).unwrap());
        assert!(
            problems.is_empty(),
            "{} depends on {problems:?}",
            path.display()
        );
    }
}

#[test]
fn native_features_stay_separate_and_the_session_is_provider_independent() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for (name, layer) in [
        ("account", Layer::Account),
        ("chat", Layer::Chat),
        ("private_fs", Layer::PrivateFs),
        ("terminal", Layer::Terminal),
    ] {
        check_sources(&root.join(name).with_extension("rs"), layer);
        check_sources(&root.join(name), layer);
    }
}

#[test]
fn checks_grouped_imports_aliases_and_qualified_paths_without_matching_comments_or_tests() {
    for (layer, source) in [
        (Layer::Account, "use crate::{self, chat as other};"),
        (
            Layer::Account,
            "fn send() { kipivo_agent::Launch::External {}; }",
        ),
        (Layer::Account, "use reqwest::Client;"),
        (Layer::Account, "use tauri_plugin_opener::OpenerExt;"),
        (Layer::Chat, "use super::account::Account;"),
        (Layer::Chat, "use crate::terminal::Terminals;"),
        (Layer::Chat, "use kipivo_agent::pty::Terminal;"),
        (Layer::Session, "use kipivo_agent::pty as shell;"),
        (Layer::Session, "fn leak() { Launch::Pi {}; }"),
        (Layer::Session, "fn leak() { Launch::Kipivo {}; }"),
        (Layer::Terminal, "use kipivo_agent::Launch;"),
        (Layer::Terminal, "use crate::chat::start_agent;"),
        (Layer::Terminal, "use crate::account::Credentials;"),
        (
            Layer::Session,
            "use kipivo_agent::Launch::{Codex as DefaultProvider, External};",
        ),
        (Layer::Session, "fn leak(_: Option<tauri::Window>) {}"),
        (Layer::Session, "use super::*;"),
        (Layer::Session, "use super::Chat as ConcreteSession;"),
        (Layer::Session, "use kipivo_agent::*;"),
        (Layer::Session, "use crate::chat::choose_folder as pick;"),
        (Layer::Session, "use super::scratch_folder;"),
        (Layer::Session, "use tokio::process::Command;"),
    ] {
        assert!(!Boundary::inspect(layer, source).is_empty(), "{source}");
    }
    let valid = r#"
        use kipivo_agent::{Launch, Job};
        fn local() { let _ = TurnError::Chat(ChatError::ChatBusy); }
        // tauri::Window is outside this layer.
        #[cfg(test)] mod tests { use super::*; }
        fn label() -> &'static str { "Codex" }
    "#;
    assert!(Boundary::inspect(Layer::Session, valid).is_empty());
}
