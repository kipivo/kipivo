mod approvals;
mod attachments;
mod daemon;
mod executor;
mod git;
mod job;
mod process;
mod spool;
mod state;
pub mod wire;

pub use daemon::run_daemon;
pub use git::{Repository, inspect_repository};
pub use state::{Binding, Credentials, Home, api_url};

pub const fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
