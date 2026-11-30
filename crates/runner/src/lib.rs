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
pub use binding::link_repository;
#[cfg(unix)]
pub use daemon::run_daemon;
#[cfg(unix)]
pub use executor::{ExecutorProbe, probe_executors};
#[cfg(unix)]
pub use git::{
    Repository, RepositoryHealth, inspect_binding, inspect_repository, local_run_worktree,
};
#[cfg(unix)]
pub use logging::{LOG_GENERATIONS, MAX_LOG_BYTES, Redactor, open_daemon_log};
#[cfg(unix)]
pub use probe::git_version;
#[cfg(unix)]
pub use state::{Binding, Credentials, Home};

pub const fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
