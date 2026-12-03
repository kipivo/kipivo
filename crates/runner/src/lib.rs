mod api_url;
#[cfg(unix)]
mod approvals;
#[cfg(unix)]
mod attachments;
#[cfg(unix)]
mod binding;
#[cfg(unix)]
mod daemon;
#[cfg(unix)]
mod directory;
#[cfg(unix)]
mod executor;
#[cfg(unix)]
mod git;
#[cfg(unix)]
mod job;
#[cfg(unix)]
mod logging;
#[cfg(unix)]
mod probe;
#[cfg(unix)]
mod process;
#[cfg(unix)]
mod spool;
#[cfg(unix)]
mod state;
#[cfg(unix)]
mod terminal_log;
#[cfg(unix)]
pub mod wire;

pub use api_url::api_url;
#[cfg(unix)]
pub use binding::{
    LinkTarget, UnlinkFailure, UnlinkReport, UnlinkTarget, inspect_target, link_directory,
    link_repository, link_target, unlink_repositories,
};
#[cfg(unix)]
pub use daemon::{run_daemon, run_daemon_with_labels};
#[cfg(unix)]
pub use directory::{DirectoryTarget, inspect_directory};
#[cfg(unix)]
pub use executor::{ExecutorProbe, probe_executors};
#[cfg(unix)]
pub use git::{
    Repository, RepositoryCandidate, RepositoryHealth, inspect_binding, inspect_repository,
    list_worktrees, local_run_worktree, prune_worktrees, repository_root, scan_local_repositories,
    scan_repositories_to_depth,
};
#[cfg(unix)]
pub use job::validate_checks;
#[cfg(unix)]
pub use logging::{LOG_GENERATIONS, MAX_LOG_BYTES, Redactor, open_daemon_log};
#[cfg(unix)]
pub use probe::git_version;
#[cfg(unix)]
pub use state::{Binding, Credentials, Home, ProjectKind, StoppedDaemon, UserSession};

pub const fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(unix)]
pub use executor::terminal::{
    TerminalAgent, away_enabled, focus_terminal, hook_status, managed_hooks, relay_hook, set_away,
    terminal_profiles,
};
