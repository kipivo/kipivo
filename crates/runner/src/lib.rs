mod api_url;
#[cfg(unix)]
mod approvals;
#[cfg(unix)]
mod attachments;
#[cfg(unix)]
mod daemon;
#[cfg(unix)]
mod executor;
#[cfg(unix)]
mod git;
#[cfg(unix)]
mod job;
#[cfg(unix)]
mod process;
#[cfg(unix)]
mod spool;
#[cfg(unix)]
mod state;
#[cfg(unix)]
pub mod wire;

pub use api_url::api_url;
#[cfg(unix)]
pub use daemon::run_daemon;
#[cfg(unix)]
pub use git::{Repository, inspect_repository};
#[cfg(unix)]
pub use state::{Binding, Credentials, Home};

pub const fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
