//! Syntactic locations, not type resolution. Never keep file bodies,
// comments, arbitrary string literals or parser trees in a project index.
use tree_sitter::Node;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Definition,
    Reference,
    Call,
    Import,
}

pub struct Fact {
    pub role: Role,
    pub name: String,
    pub line: usize,
    pub end: usize,
    pub caller: Option<String>,
}

const MAX_NAME: usize = 160;
const MAX_PER_FILE: usize = 8192;

fn identifier(node: Node, text: &str) -> Option<String> {
    if node.byte_range().len() > MAX_NAME {
        return None;
    }
    let value = node.utf8_text(text.as_bytes()).ok()?;
    (!value.is_empty() && !value.chars().any(char::is_control)).then(|| value.to_owned())
}

fn is_identifier(node: Node) -> bool {
    matches!(
        node.kind(),
        "identifier"
            | "type_identifier"
            | "field_identifier"
            | "property_identifier"
            | "shorthand_property_identifier"
            | "package_identifier"
            | "private_property_identifier"
    )
}

fn function_name(node: Node<'_>) -> Option<Node<'_>> {
    match node.kind() {
        "function_declaration"
        | "method_declaration"
        | "method_definition"
        | "function_definition"
        | "function_item"
        | "generator_function_declaration"
        | "function_expression"
        | "function_signature_item"
        | "method_signature" => node.child_by_field_name("name"),
        "variable_declarator" | "assignment" | "lexical_binding" | "let_declaration" => {
            let value = node
                .child_by_field_name("value")
                .or_else(|| node.child_by_field_name("right"))?;
            matches!(
                value.kind(),
                "arrow_function" | "function_expression" | "lambda" | "closure_expression"
            )
            .then(|| {
                node.child_by_field_name("name")
                    .or_else(|| node.child_by_field_name("left"))
                    .or_else(|| node.child_by_field_name("pattern"))
            })
            .flatten()
        }
        _ => None,
    }
}

fn definition(node: Node<'_>) -> Option<Node<'_>> {
    let parent = node.parent()?;
    let named = match parent.kind() {
        "type_spec"
        | "type_alias"
        | "class_definition"
        | "class_declaration"
        | "abstract_class_declaration"
        | "interface_declaration"
        | "type_alias_declaration"
        | "enum_declaration"
        | "variable_declarator"
        | "type_item"
        | "struct_item"
        | "enum_item"
        | "trait_item"
        | "union_item"
        | "mod_item"
        | "const_item"
        | "static_item"
        | "public_field_definition"
        | "property_signature"
        | "macro_definition"
        | "enum_variant"
        | "method_elem"
        | "method_spec" => parent.child_by_field_name("name"),
        // Go allows multiple names before a single shared type or initializer.
        "const_spec" | "var_spec" if node.kind() == "identifier" => return Some(parent),
        "field_declaration" if node.kind() == "field_identifier" => return Some(parent),
        "let_declaration" => parent.child_by_field_name("pattern"),
        "assignment" => parent.child_by_field_name("left"),
        "expression_list" => {
            let declaration = parent.parent()?;
            return (declaration.kind() == "short_var_declaration"
                && declaration.child_by_field_name("left") == Some(parent))
            .then_some(declaration);
        }
        _ => function_name(parent),
    };
    (named == Some(node)).then_some(parent)
}

// Select only the callee in obj.method(), pkg.Func[T]() and module::func().
// The receiver and the arguments remain ordinary references.
fn callee(node: Node<'_>) -> Option<Node<'_>> {
    let mut target = match node.kind() {
        "call" | "call_expression" => node.child_by_field_name("function")?,
        "new_expression" => node.child_by_field_name("constructor")?,
        "macro_invocation" => node.child_by_field_name("macro")?,
        _ => return None,
    };
    for _ in 0..12 {
        if is_identifier(target) {
            return Some(target);
        }
        target = match target.kind() {
            "attribute" => target.child_by_field_name("attribute")?,
            "member_expression" => target.child_by_field_name("property")?,
            "selector_expression" | "field_expression" => target.child_by_field_name("field")?,
            "scoped_identifier" => target.child_by_field_name("name")?,
            "index_expression" => target.child_by_field_name("operand")?,
            "generic_function" => target.child_by_field_name("function")?,
            "parenthesized_expression" => target.named_child(0)?,
            _ => return None,
        };
    }
    None
}

fn module_node<'a>(node: Node<'a>, text: &str) -> Option<Node<'a>> {
    let value = match node.kind() {
        "import_statement" | "export_statement" => node.child_by_field_name("source")?,
        "import_spec" => node.child_by_field_name("path")?,
        "import_from_statement" => node.child_by_field_name("module_name")?,
        "mod_item" if node.child_by_field_name("body").is_none() => {
            node.child_by_field_name("name")?
        }
        "call_expression" => {
            let f = node
                .child_by_field_name("function")?
                .utf8_text(text.as_bytes())
                .ok()?;
            if !matches!(f, "require" | "import") {
                return None;
            }
            let arg = node.child_by_field_name("arguments")?.named_child(0)?;
            if arg.kind() != "string" {
                return None;
            }
            arg
        }
        _ => return None,
    };
    Some(value)
}

fn module_name(node: Node, text: &str) -> Option<String> {
    let raw = identifier(node, text)?;
    let module = raw.trim_matches(['"', '\'', '`']);
    if module.is_empty()
        || module.contains("://")
        || !module
            .chars()
            .all(|c| c.is_alphanumeric() || "_$@#-.:/".contains(c))
    {
        return None;
    }
    Some(module.to_owned())
}

#[derive(Default)]
pub struct Facts {
    pub items: Vec<Fact>,
    pub limited: bool,
}

impl Facts {
    pub fn collect(node: Node, text: &str) -> Self {
        let mut facts = Self::default();
        facts.visit(node, text, 0, None, None);
        facts
    }

    fn record_import(&mut self, node: Node, name: String) {
        if self.items.len() >= MAX_PER_FILE || name.len() > MAX_NAME {
            self.limited = true;
            return;
        }
        self.items.push(Fact {
            role: Role::Import,
            name,
            line: node.start_position().row + 1,
            end: node.end_position().row + 1,
            caller: None,
        });
    }

    // Keep the path of each leaf, without aliases, e.g. crate::io::read
    // for use crate::io::{read as load, write}.
    fn rust_import(&mut self, node: Node, text: &str, prefix: &str, depth: usize) {
        if depth > 32 || prefix.len() > MAX_NAME || self.items.len() >= MAX_PER_FILE {
            self.limited = true;
            return;
        }
        match node.kind() {
            "scoped_use_list" => {
                let path = node
                    .child_by_field_name("path")
                    .and_then(|n| module_name(n, text));
                if let (Some(path), Some(list)) = (path, node.child_by_field_name("list")) {
                    self.rust_import(list, text, &format!("{prefix}{path}::"), depth + 1);
                }
            }
            "use_list" => {
                let mut cur = node.walk();
                for item in node.named_children(&mut cur) {
                    self.rust_import(item, text, prefix, depth + 1);
                }
            }
            "use_as_clause" => {
                if let Some(path) = node.child_by_field_name("path") {
                    self.rust_import(path, text, prefix, depth + 1);
                }
            }
            "use_wildcard" => {
                if let Some(path) = node.named_child(0) {
                    self.rust_import(path, text, prefix, depth + 1)
                } else if !prefix.is_empty() {
                    self.record_import(node, prefix.trim_end_matches("::").to_string());
                }
            }
            _ => {
                if let Some(path) = module_name(node, text) {
                    let name = if path == "self" && !prefix.is_empty() {
                        prefix.trim_end_matches("::").to_owned()
                    } else {
                        format!("{prefix}{path}")
                    };
                    self.record_import(node, name)
                }
            }
        }
    }

    fn visit(
        &mut self,
        node: Node,
        text: &str,
        depth: usize,
        owner: Option<&str>,
        called: Option<usize>,
    ) {
        if depth > 128 || self.items.len() >= MAX_PER_FILE {
            self.limited = true;
            return;
        }
        if node.kind() == "use_declaration" {
            if let Some(arg) = node.child_by_field_name("argument") {
                self.rust_import(arg, text, "", 0);
            }
        } else if node.kind() == "import_statement" && node.child_by_field_name("source").is_none()
        {
            let mut cur = node.walk();
            for item in node.children_by_field_name("name", &mut cur) {
                let module = item.child_by_field_name("name").unwrap_or(item);
                if let Some(name) = module_name(module, text) {
                    self.record_import(module, name);
                }
            }
        } else if let Some(name) = module_node(node, text).and_then(|v| module_name(v, text)) {
            self.record_import(node, name);
        }
        if is_identifier(node) {
            if let Some(name) = identifier(node, text) {
                let decl = definition(node);
                let role = if decl.is_some() {
                    Role::Definition
                } else if called == Some(node.id()) {
                    Role::Call
                } else {
                    Role::Reference
                };
                self.items.push(Fact {
                    role,
                    name,
                    line: node.start_position().row + 1,
                    end: decl.unwrap_or(node).end_position().row + 1,
                    caller: owner.filter(|_| role == Role::Call).map(str::to_owned),
                });
            }
            return;
        }
        let own = function_name(node).and_then(|n| identifier(n, text));
        let owner = own.as_deref().or(owner);
        let called = callee(node).map(|n| n.id()).or(called);
        let mut cursor = node.walk();
        for child in node.named_children(&mut cursor) {
            if self.items.len() >= MAX_PER_FILE {
                self.limited = true;
                break;
            }
            self.visit(child, text, depth + 1, owner, called);
        }
    }
}
