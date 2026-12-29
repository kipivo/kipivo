//! Unified Rust CLI entrypoint for Kipivo (ADR-0012).
//! Hosts `ask`, interactive `repl`, `provider`, `config`, `serve` (authenticated
//! localhost WebSocket core), read-only Git/analysis commands, and sandboxed
//! execution through `kipivo-core`.
#![forbid(unsafe_code)]

use std::env;
use std::io::{self, IsTerminal, Read};
use std::path::PathBuf;
use std::process::ExitCode;

mod chat;
use chat::{Chat, compose_ask_prompt, read_piped_stdin};

use clap::{Parser, Subcommand};
use kipivo_core::db::CoreDb;
use kipivo_core::providers;
use serde_json::{Value, json};

#[derive(Debug, Parser)]
#[command(
    name = "kipivo",
    bin_name = "kipivo",
    version,
    about = "Kipivo Rust CLI and local core"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, clap::Args)]
struct ServerTarget {
    #[arg(long)]
    port: u16,
    /// Use the same profile as the running server. Defaults to KIPIVO_DATA_DIR or ~/.kipivo/cli.
    #[arg(long)]
    data_dir: Option<String>,
}

impl ServerTarget {
    fn call(self, method: &str, params: Value) -> Result<Value, String> {
        kipivo_core::serve::call_ws(self.port, &default_data_dir(self.data_dir)?, method, params)
    }
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Ask Kipivo a question with live streaming output and tool steps.
    Ask {
        /// Prompt text to send to the model (optional when piping input via stdin).
        prompt: Option<String>,
        /// Project root directory for file/search/Git tools (defaults to current directory).
        #[arg(long)]
        root: Option<String>,
        /// Attach one or more project-relative files as context (validated against security policy).
        #[arg(short = 'a', long = "attach")]
        attach: Vec<String>,
        /// Allow the model to edit files via `write_file` (with SQLite undo tracking).
        #[arg(long)]
        write: bool,
        /// Provider ID or name. Defaults to the configured source, then the first provider.
        #[arg(long)]
        provider: Option<String>,
        /// Optional port of an already running `kipivo serve` instance.
        #[arg(long)]
        port: Option<u16>,
        /// Profile data directory (defaults to `$KIPIVO_DATA_DIR` or `~/.kipivo/cli`).
        #[arg(long)]
        data_dir: Option<String>,
    },
    /// Start a lightweight interactive multi-turn terminal REPL.
    Repl {
        /// Project root directory for file/search/Git tools (defaults to current directory).
        #[arg(long)]
        root: Option<String>,
        /// Allow the model to edit files via `write_file`.
        #[arg(long)]
        write: bool,
        /// Provider ID or name. Defaults to the configured source, then the first provider.
        #[arg(long)]
        provider: Option<String>,
        /// Optional port of an already running `kipivo serve` instance.
        #[arg(long)]
        port: Option<u16>,
        /// Profile data directory (defaults to `$KIPIVO_DATA_DIR` or `~/.kipivo/cli`).
        #[arg(long)]
        data_dir: Option<String>,
    },
    /// Restore a tracked file if it has not changed since the write.
    Undo {
        /// Receipt printed by a successful write_file step.
        id: String,
        #[arg(long)]
        port: Option<u16>,
        #[arg(long)]
        data_dir: Option<String>,
    },
    /// Configure LLM providers and models from the terminal.
    Provider {
        /// Profile data directory (defaults to `$KIPIVO_DATA_DIR` or `~/.kipivo/cli`).
        #[arg(long)]
        data_dir: Option<String>,
        #[command(subcommand)]
        action: ProviderAction,
    },
    /// View or update Kipivo configuration in `kipivo.sqlite3`.
    Config {
        /// Optional port of an already running `kipivo serve` instance.
        #[arg(long)]
        port: Option<u16>,
        /// Profile data directory (defaults to `$KIPIVO_DATA_DIR` or `~/.kipivo/cli`).
        #[arg(long)]
        data_dir: Option<String>,
        #[command(subcommand)]
        action: ConfigAction,
    },
    /// Start the authenticated localhost WebSocket server (`127.0.0.1`).
    Serve {
        #[arg(long, default_value_t = 0)]
        port: u16,
        /// Profile directory. Defaults to KIPIVO_DATA_DIR or ~/.kipivo/cli.
        #[arg(long)]
        data_dir: Option<String>,
        #[arg(long)]
        ready_stdout: bool,
        #[arg(long)]
        exit_on_stdin_eof: bool,
    },
    /// Check if a local `kipivo serve` instance is healthy on 127.0.0.1:<port>.
    Health {
        #[arg(long)]
        port: u16,
    },
    /// Send an authenticated JSON-RPC call to a running `kipivo serve`.
    Rpc {
        #[command(flatten)]
        target: ServerTarget,
        method: String,
        #[arg(long, default_value = "{}")]
        params: String,
    },
    /// List, create, cancel, or clear durable tasks on a running `kipivo serve`.
    Tasks {
        #[command(flatten)]
        target: ServerTarget,
        #[command(subcommand)]
        action: TaskAction,
    },
    /// Manage scheduled routines on a running `kipivo serve`.
    Routines {
        #[command(flatten)]
        target: ServerTarget,
        #[command(subcommand)]
        action: RoutineAction,
    },
    /// Browse or search persisted chat history (via `kipivo serve` or local SQLite).
    History {
        /// Optional port of an already running `kipivo serve` instance.
        #[arg(long)]
        port: Option<u16>,
        /// Profile data directory (defaults to `$KIPIVO_DATA_DIR` or `~/.kipivo/cli`).
        #[arg(long)]
        data_dir: Option<String>,
        #[command(subcommand)]
        action: HistoryAction,
    },
    /// Read profile settings from a running `kipivo serve`.
    Settings {
        #[command(flatten)]
        target: ServerTarget,
    },
    /// Report compiled helper capabilities.
    Capabilities,
    /// Run a persistent framed stdio reader bound to a project root.
    ReadStdio {
        #[arg(long)]
        root: String,
    },
    /// Inspect read-only Git summary for a repository.
    GitSummary {
        #[arg(long)]
        root: String,
    },
    /// Inspect read-only Git status for a repository.
    GitStatus {
        #[arg(long)]
        root: String,
    },
    /// Inspect bounded Git commit history for a repository.
    GitLog {
        #[arg(long)]
        root: String,
    },
    /// Print structural outline for a project file.
    Outline {
        #[arg(long)]
        root: String,
        file: String,
    },
    /// Print structural map for a project or subdirectory.
    Map {
        #[arg(long)]
        root: String,
        #[arg(long)]
        path: Option<String>,
    },
    /// Run a sandboxed command (macOS Seatbelt when available).
    Exec {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
}

#[derive(Debug, Subcommand)]
enum ProviderAction {
    /// List configured providers (API keys are never printed).
    List,
    /// Add a new provider profile.
    Add {
        #[arg(long)]
        name: String,
        #[arg(long)]
        model: String,
        #[arg(long)]
        base_url: String,
        #[arg(long, default_value = "openai-completions")]
        api: String,
        /// Explicit key. Prefer --api-key-stdin to keep the key out of process arguments.
        #[arg(long)]
        api_key: Option<String>,
        /// Read one API key from a pipe or redirected file.
        #[arg(long, conflicts_with = "api_key")]
        api_key_stdin: bool,
        #[arg(long, default_value_t = 128_000)]
        context_window: usize,
    },
    /// Remove a provider by ID or name.
    Remove { selector: String },
}

#[derive(Debug, Subcommand)]
enum ConfigAction {
    /// Print the current configuration as JSON.
    Get,
    /// Update one or more configuration fields.
    Set {
        #[arg(long)]
        locale: Option<String>,
        #[arg(long)]
        theme: Option<String>,
        #[arg(long)]
        default_source: Option<String>,
        #[arg(long)]
        instructions: Option<String>,
    },
}

#[derive(Debug, Subcommand)]
enum TaskAction {
    List,
    Create {
        #[arg(long)]
        title: String,
        #[arg(long)]
        prompt: String,
        #[arg(long, default_value = "")]
        project: String,
        #[arg(long)]
        schedule: Option<String>,
        #[arg(long)]
        request_id: Option<String>,
    },
    Cancel {
        id: String,
        #[arg(long)]
        expected_revision: Option<u64>,
    },
    ClearCompleted,
}

#[derive(Debug, Subcommand)]
enum RoutineAction {
    List,
    Create {
        #[arg(long)]
        title: String,
        #[arg(long)]
        prompt: String,
        #[arg(long, default_value = "")]
        project: String,
        #[arg(long)]
        schedule: String,
        #[arg(long, default_value = "UTC")]
        timezone: String,
        #[arg(long, default_value = "coalesce")]
        missed_run_policy: String,
        #[arg(long, default_value = "")]
        provider: String,
    },
    Pause {
        id: String,
        #[arg(long)]
        cancel_active: bool,
    },
    Resume {
        id: String,
    },
    Run {
        id: String,
    },
    Runs {
        id: String,
        #[arg(long, default_value_t = 12)]
        limit: usize,
    },
    Preview {
        #[arg(long)]
        schedule: String,
        #[arg(long, default_value = "UTC")]
        timezone: String,
        #[arg(long, default_value = "coalesce")]
        missed_run_policy: String,
        #[arg(long, default_value_t = 3)]
        count: usize,
    },
    Delete {
        id: String,
        #[arg(long)]
        cancel_active: bool,
    },
}

#[derive(Debug, Subcommand)]
enum HistoryAction {
    List {
        #[arg(long, default_value_t = 50)]
        limit: usize,
    },
    Search {
        query: String,
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
}

fn read_api_key(input: impl Read) -> Result<String, String> {
    let mut bytes = Vec::new();
    input
        .take((providers::MAX_API_KEY_BYTES + 3) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "cannot read API key from stdin")?;
    if bytes.ends_with(b"\n") {
        bytes.pop();
        if bytes.ends_with(b"\r") {
            bytes.pop();
        }
    }
    if bytes.is_empty()
        || bytes.len() > providers::MAX_API_KEY_BYTES
        || !bytes.iter().all(u8::is_ascii_graphic)
    {
        return Err("expected one nonempty API key on stdin (up to 4096 bytes)".into());
    }
    String::from_utf8(bytes).map_err(|_| "invalid API key on stdin".into())
}

fn default_data_dir(explicit: Option<String>) -> Result<PathBuf, String> {
    if let Some(dir) = explicit
        && !dir.trim().is_empty()
    {
        return Ok(PathBuf::from(dir));
    }
    if let Ok(env_dir) = env::var("KIPIVO_DATA_DIR")
        && !env_dir.trim().is_empty()
    {
        return Ok(PathBuf::from(env_dir));
    }
    let home = env::var("HOME")
        .or_else(|_| env::var("USERPROFILE"))
        .map_err(|_| "cannot determine home directory; pass --data-dir".to_string())?;
    Ok(PathBuf::from(home).join(".kipivo").join("cli"))
}

fn resolve_root(explicit: Option<String>) -> Result<PathBuf, String> {
    let raw = match explicit {
        Some(dir) if !dir.trim().is_empty() => PathBuf::from(dir),
        _ => env::current_dir().map_err(|e| format!("cannot read cwd: {e}"))?,
    };
    raw.canonicalize()
        .map_err(|e| format!("invalid project root {}: {e}", raw.display()))
}

fn print_json(value: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(|e| format!("encode json: {e}"))?;
    println!("{text}");
    Ok(())
}

fn dispatch_cli(cli: Cli) -> Result<(), String> {
    match cli.command {
        Command::Ask {
            prompt,
            root,
            attach,
            write,
            provider,
            port,
            data_dir,
        } => {
            let dir = default_data_dir(data_dir)?;
            let project_root = resolve_root(root)?;
            let stdin_text = read_piped_stdin()?;
            let combined_prompt = compose_ask_prompt(
                &project_root,
                prompt.as_deref(),
                &attach,
                stdin_text.as_deref(),
            )?;
            Chat::open(&dir, &project_root, port, write, provider)?.ask(&combined_prompt)
        }
        Command::Repl {
            root,
            write,
            provider,
            port,
            data_dir,
        } => {
            let dir = default_data_dir(data_dir)?;
            let root = resolve_root(root)?;
            Chat::open(&dir, &root, port, write, provider)?.repl()
        }
        Command::Undo { id, port, data_dir } => {
            let dir = default_data_dir(data_dir)?;
            let reply = if let Some(port) = port {
                kipivo_core::serve::call_ws(port, &dir, "fs.undo", json!({"id": id}))?
            } else {
                let restored = CoreDb::open(&dir)?
                    .undo_write(&id)?
                    .ok_or("undo batch not found")?;
                json!({"restored":restored})
            };
            print_json(&reply)
        }
        Command::Provider { data_dir, action } => {
            let dir = default_data_dir(data_dir)?;
            match action {
                ProviderAction::List => {
                    let list = providers::list_public(&dir)?;
                    print_json(&json!({ "providers": list }))
                }
                ProviderAction::Add {
                    name,
                    model,
                    base_url,
                    api,
                    api_key,
                    api_key_stdin,
                    context_window,
                } => {
                    let key = if api_key_stdin {
                        if io::stdin().is_terminal() {
                            return Err("pipe a key or redirect a file to --api-key-stdin".into());
                        }
                        read_api_key(io::stdin().lock())?
                    } else {
                        api_key.unwrap_or_default()
                    };
                    let added = providers::add_provider(
                        &dir,
                        name,
                        model,
                        base_url,
                        api,
                        key,
                        context_window,
                    )?;
                    print_json(&json!(added))
                }
                ProviderAction::Remove { selector } => {
                    let removed = providers::remove_provider(&dir, &selector)?;
                    print_json(&json!({ "removed": removed }))
                }
            }
        }
        Command::Config {
            port,
            data_dir,
            action,
        } => {
            let dir = default_data_dir(data_dir)?;
            match action {
                ConfigAction::Get => {
                    if let Some(p) = port {
                        let reply =
                            kipivo_core::serve::call_ws(p, &dir, "settings.get", json!({}))?;
                        return print_json(&reply);
                    }
                    let db = CoreDb::open(&dir)?;
                    let settings = db.load_settings()?;
                    print_json(&json!(settings))
                }
                ConfigAction::Set {
                    locale,
                    theme,
                    default_source,
                    instructions,
                } => {
                    let patch = kipivo_core::storage::SettingsPatch {
                        locale,
                        theme,
                        default_source,
                        custom_instructions: instructions,
                    };
                    let result = if let Some(p) = port {
                        kipivo_core::serve::call_ws(p, &dir, "settings.patch", json!(patch))?
                    } else {
                        json!(CoreDb::open(&dir)?.patch_settings(patch)?)
                    };
                    print_json(&result)
                }
            }
        }
        Command::Serve {
            port,
            data_dir,
            ready_stdout,
            exit_on_stdin_eof,
        } => kipivo_core::serve::run_with(kipivo_core::serve::ServeOptions {
            port,
            data_dir: default_data_dir(data_dir)?,
            ready_stdout,
            exit_on_stdin_eof,
        }),
        Command::Health { port } => kipivo_core::serve::check_health(port),
        Command::Rpc {
            target,
            method,
            params,
        } => {
            let parsed: Value =
                serde_json::from_str(&params).map_err(|e| format!("invalid --params JSON: {e}"))?;
            let reply = target.call(&method, parsed)?;
            print_json(&reply)
        }
        Command::Tasks { target, action } => {
            let reply = match action {
                TaskAction::List => target.call("tasks.list", json!({}))?,
                TaskAction::Create {
                    title,
                    prompt,
                    project,
                    schedule,
                    request_id,
                } => target.call(
                    "tasks.create",
                    json!({
                        "title": title,
                        "prompt": prompt,
                        "project": project,
                        "schedule": schedule,
                        "request_id": request_id,
                    }),
                )?,
                TaskAction::Cancel {
                    id,
                    expected_revision,
                } => target.call(
                    "tasks.update",
                    json!({
                        "id": id,
                        "status": "cancelled",
                        "expected_revision": expected_revision,
                    }),
                )?,
                TaskAction::ClearCompleted => target.call("tasks.clear_completed", json!({}))?,
            };
            print_json(&reply)
        }
        Command::Routines { target, action } => {
            let reply = match action {
                RoutineAction::List => target.call("routines.list", json!({}))?,
                RoutineAction::Create {
                    title,
                    prompt,
                    project,
                    schedule,
                    timezone,
                    missed_run_policy,
                    provider,
                } => target.call(
                    "routines.create",
                    json!({
                        "title": title,
                        "prompt": prompt,
                        "project": project,
                        "schedule": schedule,
                        "timezone": timezone,
                        "missed_run_policy": missed_run_policy,
                        "provider": provider,
                    }),
                )?,
                RoutineAction::Pause { id, cancel_active } => target.call(
                    "routines.pause",
                    json!({ "id": id, "cancelActive": cancel_active }),
                )?,
                RoutineAction::Resume { id } => {
                    target.call("routines.resume", json!({ "id": id }))?
                }
                RoutineAction::Run { id } => target.call("routines.run", json!({ "id": id }))?,
                RoutineAction::Runs { id, limit } => {
                    target.call("routines.runs", json!({ "id": id, "limit": limit }))?
                }
                RoutineAction::Preview {
                    schedule,
                    timezone,
                    missed_run_policy,
                    count,
                } => target.call(
                    "routines.preview",
                    json!({
                        "schedule": schedule,
                        "timezone": timezone,
                        "missed_run_policy": missed_run_policy,
                        "count": count,
                    }),
                )?,
                RoutineAction::Delete { id, cancel_active } => target.call(
                    "routines.delete",
                    json!({ "id": id, "cancelActive": cancel_active }),
                )?,
            };
            print_json(&reply)
        }
        Command::History {
            port,
            data_dir,
            action,
        } => {
            let dir = default_data_dir(data_dir)?;
            if let Some(p) = port {
                let reply = match action {
                    HistoryAction::List { limit } => kipivo_core::serve::call_ws(
                        p,
                        &dir,
                        "history.list",
                        json!({ "limit": limit }),
                    )?,
                    HistoryAction::Search { query, limit } => kipivo_core::serve::call_ws(
                        p,
                        &dir,
                        "history.search",
                        json!({ "query": query, "limit": limit }),
                    )?,
                };
                return print_json(&reply);
            }
            let db = CoreDb::open(&dir)?;
            let reply = match action {
                HistoryAction::List { limit } => {
                    json!({ "chats": db.list_chats(limit)? })
                }
                HistoryAction::Search { query, limit } => {
                    json!({ "hits": db.search_chats(&query, limit)? })
                }
            };
            print_json(&reply)
        }
        Command::Settings { target } => print_json(&target.call("settings.get", json!({}))?),
        Command::Capabilities => kipivo_core::dispatch("capabilities", &[]),
        Command::ReadStdio { root } => {
            kipivo_core::dispatch("read-stdio", &["--root".into(), root])
        }
        Command::GitSummary { root } => {
            kipivo_core::dispatch("git-summary", &["--root".into(), root])
        }
        Command::GitStatus { root } => {
            kipivo_core::dispatch("git-status", &["--root".into(), root])
        }
        Command::GitLog { root } => kipivo_core::dispatch("git-log", &["--root".into(), root]),
        Command::Outline { root, file } => {
            kipivo_core::dispatch("outline", &["--root".into(), root, file])
        }
        Command::Map { root, path } => {
            let mut args = vec!["--root".into(), root];
            if let Some(p) = path {
                args.push("--path".into());
                args.push(p);
            }
            kipivo_core::dispatch("map", &args)
        }
        Command::Exec { args } => kipivo_core::dispatch("exec", &args),
    }
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match dispatch_cli(cli) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("kipivo: {message}");
            ExitCode::from(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_serve_and_git_subcommands() {
        let serve = Cli::try_parse_from([
            "kipivo",
            "serve",
            "--port",
            "4864",
            "--data-dir",
            "/tmp/kipivo",
            "--ready-stdout",
            "--exit-on-stdin-eof",
        ])
        .expect("parse serve");
        assert!(matches!(
            serve.command,
            Command::Serve {
                port: 4864,
                ready_stdout: true,
                exit_on_stdin_eof: true,
                ..
            }
        ));

        let git = Cli::try_parse_from(["kipivo", "git-summary", "--root", "."]).expect("parse git");
        assert!(matches!(git.command, Command::GitSummary { .. }));
    }

    #[test]
    fn server_commands_all_accept_the_default_profile() {
        for args in [
            "serve --port 4864",
            "rpc --port 4864 hello",
            "tasks --port 4864 list",
            "routines --port 4864 list",
            "routines --port 4864 pause routine-1",
            "routines --port 4864 resume routine-1",
            "routines --port 4864 run routine-1",
            "routines --port 4864 runs routine-1",
            "routines --port 4864 preview --schedule {\"kind\":\"interval\",\"zone\":\"UTC\",\"interval\":15}",
            "settings --port 4864",
        ] {
            Cli::try_parse_from(std::iter::once("kipivo").chain(args.split_whitespace())).unwrap();
        }
    }

    #[test]
    fn accepts_a_single_bounded_piped_key_without_echoing_errors() {
        let max = "x".repeat(providers::MAX_API_KEY_BYTES);
        for ending in ["", "\n", "\r\n"] {
            assert_eq!(
                read_api_key(format!("{max}{ending}").as_bytes()).unwrap(),
                max
            );
        }
        for bad in [
            "",
            " ",
            "\r\n",
            "synthetic\nother",
            "synthetic\n\n",
            &format!("{max}x"),
        ] {
            let error = read_api_key(bad.as_bytes()).unwrap_err();
            assert!(!error.contains("synthetic"));
        }
        let args = [
            "kipivo",
            "provider",
            "add",
            "--name",
            "fixture",
            "--model",
            "local",
            "--base-url",
            "http://127.0.0.1:9000/v1",
            "--api-key-stdin",
        ];
        assert!(Cli::try_parse_from(args).is_ok());
        let error =
            Cli::try_parse_from(args.into_iter().chain(["--api-key", "synthetic"])).unwrap_err();
        assert_eq!(error.kind(), clap::error::ErrorKind::ArgumentConflict);
        assert!(!error.to_string().contains("synthetic"));
    }

    #[test]
    fn parses_ask_repl_provider_and_config_subcommands() {
        let ask = Cli::try_parse_from(["kipivo", "ask", "explain this repo", "--write"])
            .expect("parse ask");
        assert!(matches!(ask.command, Command::Ask { write: true, .. }));

        let repl = Cli::try_parse_from(["kipivo", "repl", "--port", "4864"]).expect("parse repl");
        assert!(matches!(
            repl.command,
            Command::Repl {
                port: Some(4864),
                ..
            }
        ));

        let add = Cli::try_parse_from([
            "kipivo",
            "provider",
            "add",
            "--name",
            "Local",
            "--model",
            "gpt-test",
            "--base-url",
            "http://127.0.0.1:8080/v1",
        ])
        .expect("parse provider add");
        assert!(matches!(
            add.command,
            Command::Provider {
                action: ProviderAction::Add { .. },
                ..
            }
        ));

        let cfg = Cli::try_parse_from(["kipivo", "config", "set", "--theme", "dark"])
            .expect("parse config set");
        assert!(matches!(
            cfg.command,
            Command::Config {
                action: ConfigAction::Set { .. },
                ..
            }
        ));

        let piped_ask = Cli::try_parse_from([
            "kipivo",
            "ask",
            "--attach",
            "src/main.rs",
            "-a",
            "README.md",
        ])
        .expect("parse piped ask with attachments");
        assert!(matches!(
            piped_ask.command,
            Command::Ask {
                prompt: None,
                ref attach,
                ..
            } if attach.len() == 2
        ));

        let hist = Cli::try_parse_from(["kipivo", "history", "search", "sqlite"])
            .expect("parse local history search");
        assert!(matches!(
            hist.command,
            Command::History {
                port: None,
                action: HistoryAction::Search { .. },
                ..
            }
        ));
    }

    #[test]
    fn compose_ask_prompt_attaches_safe_files_and_stdin() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::write(root.join("hello.txt"), "hello world\n").unwrap();
        std::fs::write(root.join(".env"), "SECRET=1\n").unwrap();

        let composed = compose_ask_prompt(
            root,
            Some("review this"),
            &["hello.txt".into()],
            Some("diff --git a/a b/a"),
        )
        .unwrap();
        assert!(composed.contains("<attached_file path=\"hello.txt\">"));
        assert!(composed.contains("hello world"));
        assert!(composed.contains("<stdin>\ndiff --git a/a b/a\n</stdin>"));
        assert!(composed.ends_with("review this"));

        // Rejects sensitive files via storage security policy.
        assert!(compose_ask_prompt(root, Some("leak"), &[".env".into()], None).is_err());
        // Rejects empty prompt without stdin or attachments.
        assert!(compose_ask_prompt(root, None, &[], None).is_err());

        std::fs::write(root.join("large.txt"), vec![b'x'; 2 * 1024 * 1024]).unwrap();
        assert!(
            compose_ask_prompt(root, None, &["large.txt".into(), "large.txt".into()], None)
                .is_err()
        );
    }
}
