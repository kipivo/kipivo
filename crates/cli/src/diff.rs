use anyhow::{Context, Result, ensure};
use kipivo_runner::wire::valid_id;
use serde::Serialize;
use serde_json::{Value, json};
use std::io::{self, IsTerminal, Write};

use crate::{
    output::{Output, field, safe},
    rpc::Rpc,
};

pub fn artifact<'a>(artifacts: &'a [Value], kind: &str) -> Option<&'a Value> {
    artifacts.iter().find(|item| item["kind"] == kind)
}

pub fn require_confirmation(truncated: bool, confirmed: bool) -> Result<()> {
    ensure!(
        !truncated || confirmed,
        "review is truncated; inspect the diff or approval, then pass --confirm-truncated"
    );
    Ok(())
}

pub fn checks(artifacts: &[Value]) -> Value {
    let Some(checks) = artifact(artifacts, "checks") else {
        return Value::Null;
    };
    if checks["truncated"] == true {
        return json!({"truncated": true});
    }
    serde_json::from_str(field(checks, "content")).unwrap_or(Value::Null)
}

pub fn print_checks(checks: &Value) {
    if checks["truncated"] == true {
        println!("The checks artifact was truncated.");
        return;
    }
    let Some(items) = checks.as_array() else {
        println!("Checks are not available.");
        return;
    };
    if items.is_empty() {
        println!("No checks ran.");
    }
    for item in items {
        let name = safe(field(item, "name"));
        let status = safe(field(item, "status"));
        println!("{name}  {status}");
        for stream in ["stdout", "stderr", "message"] {
            let value = field(item, stream).trim_end();
            if !value.is_empty() {
                println!("  {stream}\n{}", safe(value));
            }
        }
        if item["truncated"] == true {
            println!("  Output truncated.");
        }
    }
}

pub async fn show(
    rpc: &Rpc,
    artifacts: &[Value],
    run: &Value,
    stat: bool,
    output: Output,
) -> Result<()> {
    let diff = artifact(artifacts, "diff").context("diff is not available for this run")?;
    let mut patch = field(diff, "content").to_owned();
    let truncated = diff["truncated"] == true;
    let file = field(diff, "fileId");
    let full = if truncated && valid_id(file) {
        if let Ok(value) = rpc.download_diff(file).await {
            patch = value;
            true
        } else {
            false
        }
    } else {
        !truncated
    };
    let head = field(run, "headSha");
    if truncated && !output.json {
        eprintln!(
            "{}",
            if full {
                "The inline diff is truncated. Showing the full attached diff. Approval requires --confirm-truncated."
            } else {
                "The diff is truncated. Showing the available preview. Approval requires --confirm-truncated."
            }
        );
    }
    if output.json {
        let mut value = json!({"headSha": head, "truncated": truncated, "fullDiffAvailable": full});
        if stat {
            value["stat"] = json!(statistics(&patch));
        } else {
            value["diff"] = json!(patch);
        }
        return output.write(&value);
    }
    if !head.is_empty() {
        eprintln!("Head {}", safe(head));
    }
    if stat {
        let files = statistics(&patch);
        for file in &files {
            let name = safe(&file.path);
            if file.binary {
                println!("{name}  binary");
            } else {
                println!("{name}  +{}  -{}", file.insertions, file.deletions);
            }
        }
        let added: usize = files.iter().map(|file| file.insertions).sum();
        let deleted: usize = files.iter().map(|file| file.deletions).sum();
        println!(
            "{} files, {added} insertions, {deleted} deletions",
            files.len()
        );
    } else if patch.is_empty() {
        println!("No changes.");
    } else {
        let stdout = io::stdout();
        let color = stdout.is_terminal() && std::env::var_os("NO_COLOR").is_none();
        let mut out = stdout.lock();
        for line in patch.split_inclusive('\n') {
            let code = if !color { "" } else { style(line) };
            if !code.is_empty() {
                write!(out, "\x1b[{code}m")?;
            }
            write!(out, "{}", safe(line))?;
            if !code.is_empty() {
                write!(out, "\x1b[0m")?;
            }
        }
        if !patch.ends_with('\n') {
            writeln!(out)?;
        }
    }
    Ok(())
}

fn style(line: &str) -> &'static str {
    if line.starts_with("diff --git") {
        "1"
    } else {
        match line.as_bytes().first() {
            Some(b'+') => "32",
            Some(b'-') => "31",
            Some(b'@') => "36",
            _ => "",
        }
    }
}

#[derive(Default, Serialize)]
struct FileStat {
    path: String,
    insertions: usize,
    deletions: usize,
    binary: bool,
}

fn statistics(diff: &str) -> Vec<FileStat> {
    let mut files: Vec<FileStat> = Vec::new();
    let mut hunk = false;
    for line in diff.lines() {
        if let Some(header) = line.strip_prefix("diff --git ") {
            let name = header.rsplit_once(" b/").map_or(header, |(_, path)| path);
            files.push(FileStat {
                path: name.into(),
                ..Default::default()
            });
            hunk = false;
        } else if let Some(file) = files.last_mut() {
            match line {
                line if line.starts_with("@@ ") => hunk = true,
                line if !hunk && line.starts_with("+++ b/") => file.path = line[6..].to_string(),
                line if !hunk
                    && (line.starts_with("Binary files ") || line == "GIT binary patch") =>
                {
                    file.binary = true
                }
                line if hunk && line.starts_with('+') => file.insertions += 1,
                line if hunk && line.starts_with('-') => file.deletions += 1,
                _ => {}
            }
        }
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stat_counts_header_like_changes_and_binary_files() {
        let stat = statistics(
            "diff --git a/foo b/foo\n--- a/foo\n+++ b/foo\n@@ -1 +1 @@\n--- old\n+++ new\ndiff --git a/bin b/bin\nBinary files a/bin and b/bin differ\n",
        );
        assert_eq!(stat.len(), 2);
        assert_eq!(
            (&*stat[0].path, stat[0].insertions, stat[0].deletions),
            ("foo", 1, 1)
        );
        assert!(stat[1].binary);
        assert_eq!(style("+hi"), "32");
        assert_eq!(safe("+one\u{1b}[32m"), "+one\\u{1b}[32m");
    }
}
