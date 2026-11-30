mod config;
mod focus;
mod relay;
mod toml_hooks;

pub(crate) use config::profile_home;
pub use config::{TerminalAgent, hook_status, managed_hooks, terminal_profiles};
pub use focus::focus_terminal;
pub use relay::{away_enabled, relay_hook, set_away};
