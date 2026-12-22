//! Fixed launch policies for Codex, Pi and optional external ACP agents.
use super::discovery::{absolute_file, installed, piped, search_dirs};
use crate::{AgentError, ChatAccess, ModelSettings};
use std::{ffi::OsString, path::Path};
use tokio::process::Command;

pub(super) fn check_workspace(directory: &Path, access: ChatAccess) -> Result<(), AgentError> {
    // Recheck the picker's canonical path before granting writes, including on resume.
    if access != ChatAccess::ReadOnly && directory.canonicalize().ok().as_deref() != Some(directory)
    {
        return Err(AgentError::FolderUnavailable);
    }
    Ok(())
}

pub(super) fn external(directory: &Path, binary: Option<OsString>) -> Result<Command, AgentError> {
    if !directory.is_dir() {
        return Err(AgentError::FolderUnavailable);
    }
    // No PATH discovery, command-line interpolation or renderer-supplied arguments.
    let bin = binary
        .and_then(absolute_file)
        .ok_or(AgentError::ProcessUnavailable)?;
    piped(directory, &bin, &search_dirs())
}

pub(super) fn pi(
    directory: &Path,
    access: ChatAccess,
    binary: Option<OsString>,
) -> Result<(Command, Option<tempfile::TempPath>), AgentError> {
    let mut command = installed(directory, "pi", binary)?;
    check_workspace(directory, access)?;
    command.args(["--mode", "rpc"]);
    restrict_pi(&mut command, access);
    // Only the explicitly loaded extension can supply project_edit and project_write.
    // A failed load must never expose the unrestricted built-ins.
    let extension = if access == ChatAccess::WorkspaceWrite {
        use std::io::Write;
        let mut file = tempfile::Builder::new()
            .suffix(".mjs")
            .tempfile()
            .map_err(|_| AgentError::ProcessStartFailed)?;
        file.write_all(include_bytes!("../pi-workspace.mjs"))
            .map_err(|_| AgentError::ProcessStartFailed)?;
        let path = file.into_temp_path();
        command.arg("--extension").arg(&path);
        Some(path)
    } else {
        None
    };
    Ok((command, extension))
}

pub(super) fn restrict_pi(command: &mut Command, access: ChatAccess) {
    // Limit the model's tools and ignore project-local configuration and plugins.
    command.args([
        "--no-session",
        "--tools",
        match access {
            ChatAccess::ReadOnly => "read,grep,find,ls",
            ChatAccess::WorkspaceWrite => "read,grep,find,ls,project_edit,project_write",
            ChatAccess::FullAccess => "read,grep,find,ls,edit,write,bash",
        },
        "--no-extensions",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-themes",
        "--no-context-files",
        "--no-approve",
        "--offline",
    ]);
}

pub(super) fn codex(
    directory: &Path,
    resume: Option<&str>,
    access: ChatAccess,
    model: Option<&ModelSettings>,
    binary: Option<OsString>,
) -> Result<Command, AgentError> {
    // The resume argument must be one identifier, never a flag or path.
    if let Some(id) = resume
        && (!(1..=64).contains(&id.len())
            || id.starts_with('-')
            || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-'))
    {
        return Err(AgentError::ProcessFailed);
    }
    check_workspace(directory, access)?;
    let mut command = installed(directory, "codex", binary)?;
    command.args([
        "exec",
        "--json",
        "--sandbox",
        match access {
            ChatAccess::ReadOnly => "read-only",
            ChatAccess::WorkspaceWrite => "workspace-write",
            ChatAccess::FullAccess => "danger-full-access",
        },
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
    ]);
    if let Some(model) = model {
        if model.id.len() > 96
            || !model.id.starts_with(|c: char| c.is_ascii_alphanumeric())
            || !model
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return Err(AgentError::ProcessFailed);
        }
        command.args(["--model", &model.id]);
        if let Some(effort) = model.effort {
            command
                .arg("-c")
                .arg(format!("model_reasoning_effort=\"{}\"", effort.as_str()));
        }
        if model.fast {
            command.args(["-c", "service_tier=\"priority\""]);
        }
    }
    if let Some(id) = resume {
        command.args(["resume", id]);
    }
    // The prompt is sent over stdin. Never pass it as a command or an argument.
    command.arg("-");
    Ok(command)
}
