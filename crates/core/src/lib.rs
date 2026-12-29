//! Headless Rust core library: read-only Git/analysis, authenticated localhost
//! WebSocket server (`serve`), sandboxed execution, and built-in agent turns.
#![forbid(unsafe_code)]

pub mod db;
mod protocol;
pub mod providers;
mod reader;
pub mod schedule;
pub mod serve;
pub mod storage;
pub mod tasks;

use std::io::{self, Write};

use kipivo_git::{Git, Query};

pub const VERSION: &str = concat!("kipivo-core ", env!("CARGO_PKG_VERSION"));

pub fn usage() -> &'static str {
    "Usage:\n  kipivo-core --version\n  kipivo-core capabilities\n  kipivo-core read-stdio --root <dir>\n  kipivo-core serve [--port <n>] --data-dir <dir> [--ready-stdout] [--exit-on-stdin-eof]\n  kipivo-core git-view --root <dir>\n  kipivo-core exec --root <dir> [--cwd <dir>] [--scratch <dir>] [--allow-write] [--allow-net] -- <cmd> [args...]\n  kipivo-core git-status --root <dir>\n  kipivo-core git-summary --root <dir>\n  kipivo-core git-task --root <dir> [--base <oid> | <checkout> <task-id> [--clean | --review]]\n  kipivo-core git-log --root <dir>\n  kipivo-core git-commit --root <dir> <short-commit-id>\n  kipivo-core git-inspect-batch --root <dir>\n  kipivo-core git-inspect --root <dir> <relative-file>\n  kipivo-core outline --root <dir> [--max-bytes <n>] <relative-file>\n  kipivo-core map --root <dir> [--path <subdir>] [--max-files <n>] [--max-bytes <n>]"
}

fn run_git(command: &str, args: &[String]) -> Result<(), String> {
    let [flag, root, rest @ ..] = args else {
        return Err("invalid Git request".into());
    };
    if flag != "--root" {
        return Err("invalid Git request".into());
    }
    let git = Git::new(root)?;
    let data = match (command, rest) {
        ("git-view", []) => git.query(Query::View),
        ("git-status", []) => git.query(Query::Status),
        ("git-summary", []) => git.query(Query::Summary),
        ("git-log", []) => git.query(Query::Log),
        ("git-task", [] | [_, _, ..]) => git.task(rest, io::stdin().lock()),
        ("git-commit", [id]) => git.query(Query::Commit(id)),
        ("git-inspect-batch", []) => git.inspect_batch(io::stdin().lock()),
        ("git-inspect", [file]) => git.query(Query::Inspect(file)),
        _ => return Err("invalid Git request".into()),
    }?;
    io::stdout()
        .lock()
        .write_all(&data)
        .map_err(|_| "cannot write Git result".into())
}

pub fn dispatch(cmd: &str, rest: &[String]) -> Result<(), String> {
    match cmd {
        "--version" | "-V" => {
            println!("{VERSION}");
            Ok(())
        }
        "capabilities" if rest.is_empty() => {
            // The protocol describes installed features, never grants permissions.
            let sandbox = if cfg!(target_os = "macos") {
                "seatbelt"
            } else {
                "none"
            };
            println!(
                "kipivo-core/5 git-read batch-inspect task-review tree-sitter read-stdio index batch-lookup search search-many browse context {sandbox}"
            );
            Ok(())
        }
        "read-stdio" => reader::serve(rest),
        "serve" => serve::run(rest),
        "exec" => kipivo_security::exec(rest),
        "git-view" | "git-status" | "git-summary" | "git-task" | "git-log" | "git-commit"
        | "git-inspect" | "git-inspect-batch" => run_git(cmd, rest),
        "outline" => kipivo_analysis::run_outline(rest).map(|out| print!("{out}")),
        "map" => kipivo_analysis::run_map(rest).map(|out| print!("{out}")),
        _ => Err(usage().to_string()),
    }
}
