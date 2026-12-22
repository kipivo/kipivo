//! Fixed launch policies, cross-platform binary discovery and embedded bundle caching.
mod bundle;
mod discovery;
mod profiles;

use super::{AgentError, CatalogSource, ChatAccess, Interactive, Job};
pub(super) use bundle::builtin;
use discovery::installed;
use profiles::{check_workspace, codex, external, pi, restrict_pi};
use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

const EXTERNAL_BIN: &str = "KIPIVO_ACP_BIN";

pub fn external_configured() -> bool {
    env::var_os(EXTERNAL_BIN).is_some_and(|path| Path::new(&path).is_absolute())
}

pub(super) fn command(
    directory: &Path,
    job: &Job,
    profile: Option<&Path>,
) -> Result<(Command, Option<tempfile::TempPath>), AgentError> {
    let cmd = match job {
        Job::Once {
            input,
            resume,
            access,
            model,
        } => {
            if input.trim().is_empty() || input.chars().count() > crate::MAX_PROMPT_CHARS {
                return Err(AgentError::InvalidPrompt);
            }
            codex(
                directory,
                resume.as_deref(),
                *access,
                model.as_ref(),
                env::var_os("KIPIVO_CODEX_BIN"),
            )
        }
        Job::Interactive(Interactive::External, _) => {
            external(directory, env::var_os(EXTERNAL_BIN))
        }
        Job::Interactive(Interactive::Kipivo(access), _) => {
            check_workspace(directory, *access)?;
            let mode = match access {
                ChatAccess::ReadOnly => "readOnly",
                ChatAccess::WorkspaceWrite => "workspaceWrite",
                ChatAccess::FullAccess => "fullAccess",
            };
            return builtin(
                directory,
                profile.ok_or(AgentError::ProcessUnavailable)?,
                mode,
            );
        }
        Job::Interactive(Interactive::Pi(access), _) => {
            return pi(directory, *access, env::var_os("KIPIVO_PI_BIN"));
        }
    }?;
    Ok((cmd, None))
}

// Only the trusted launcher chooses sidecars. A packaged build never consults
// the project, the environment or PATH for a missing tool.
pub(super) fn tool_path(browser: bool) -> Option<PathBuf> {
    let path = if let Some(name) = option_env!("KIPIVO_BUNDLED_NODE") {
        let prefix = name.strip_suffix("-node")?;
        let tool = if browser { "agent-browser" } else { "rg" };
        env::current_exe()
            .ok()?
            .with_file_name(format!("{prefix}-{tool}{}", env::consts::EXE_SUFFIX))
    } else {
        PathBuf::from(env::var_os(if browser {
            "KIPIVO_BROWSER_BIN"
        } else {
            "KIPIVO_RG_BIN"
        })?)
    };
    (path.is_absolute() && path.symlink_metadata().is_ok_and(|m| m.is_file())).then_some(path)
}

pub(super) fn catalog(directory: &Path, source: CatalogSource) -> Result<Command, AgentError> {
    let mut command = match source {
        CatalogSource::Codex => {
            let mut cmd = installed(directory, "codex", env::var_os("KIPIVO_CODEX_BIN"))?;
            cmd.args(["debug", "models", "--bundled"]);
            cmd
        }
        CatalogSource::Pi => {
            let (command, _) = pi(
                directory,
                ChatAccess::ReadOnly,
                env::var_os("KIPIVO_PI_BIN"),
            )?;
            return Ok(command);
        }
        CatalogSource::PiList => {
            let mut cmd = installed(directory, "pi", env::var_os("KIPIVO_PI_BIN"))?;
            restrict_pi(&mut cmd, ChatAccess::ReadOnly);
            cmd.arg("--list-models");
            cmd
        }
    };
    command.stdin(Stdio::null());
    Ok(command)
}

#[cfg(test)]
mod tests;
