//! Path exclusions shared by the read-only libraries. Only the host-facing
//! binary requests the separate sandbox entry point.
#![forbid(unsafe_code)]

pub mod paths;

#[cfg(feature = "sandbox")]
mod sandbox;

/// Run an explicit exec request with the grants supplied by the Go host.
#[cfg(feature = "sandbox")]
pub fn exec(args: &[String]) -> Result<(), String> {
    sandbox::parse_exec_args(args).and_then(sandbox::run_exec)
}
