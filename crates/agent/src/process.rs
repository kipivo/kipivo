//! Own the whole process tree, even after the launcher exits or the task is dropped.
mod tools;

use crate::{AgentError, CatalogSource, Frame, Interactive, Job, executable};
use process_wrap::tokio::{ChildWrapper, CommandWrap, KillOnDrop};
use std::{path::PathBuf, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::{mpsc, watch},
    time::sleep,
};

const MAX_LINE: u64 = 8 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(600);

async fn service_command(profile: PathBuf) -> Result<(Command, tempfile::TempPath), AgentError> {
    tokio::task::spawn_blocking(move || {
        let home = profile.parent().ok_or(AgentError::ProcessUnavailable)?;
        let (mut command, script) = executable::builtin(home, &profile, "service")?;
        command.env("HOME", home).env("USERPROFILE", home);
        Ok((command, script.ok_or(AgentError::ProcessUnavailable)?))
    })
    .await
    .map_err(|_| AgentError::ProcessStartFailed)?
}

pub async fn stop_orphan(profile: PathBuf, owner: &str) -> Result<Vec<u8>, AgentError> {
    let (mut command, _script) = service_command(profile).await?;
    command.arg("--stop-orphan");
    read_once(command, Some(owner.as_bytes().to_vec())).await
}

// The explicitly started service owns its own lifetime. It must not belong to
// a turn's process group or a Windows job that closes with the desktop.
pub async fn start_service(
    profile: PathBuf,
    recover: bool,
) -> Result<tempfile::TempPath, AgentError> {
    use std::process::Stdio;
    let (mut command, script) = service_command(profile).await?;
    if recover {
        command.arg("--recover");
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    command.creation_flags(0x08000200); // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP
    let mut child = command
        .spawn()
        .map_err(|_| AgentError::ProcessStartFailed)?;
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    // The caller retains the temporary entry until the service accepts requests.
    Ok(script)
}

// Metadata probes run outside the chat slot. Only the fixed Pi catalog request
// is written to stdin, followed by EOF. The renderer cannot send a prompt here.
pub async fn model_catalog(
    directory: PathBuf,
    source: CatalogSource,
) -> Result<Vec<u8>, AgentError> {
    let cmd = tokio::task::spawn_blocking(move || executable::catalog(&directory, source))
        .await
        .map_err(|_| AgentError::ProcessStartFailed)??;
    let request = matches!(source, CatalogSource::Pi)
        .then(|| b"{\"id\":\"catalog\",\"type\":\"get_available_models\"}\n".to_vec());
    read_once(cmd, request).await
}

pub async fn profile_settings(
    directory: PathBuf,
    profile: PathBuf,
    request: Vec<u8>,
) -> Result<Vec<u8>, AgentError> {
    let (cmd, _script) =
        tokio::task::spawn_blocking(move || executable::builtin(&directory, &profile, "settings"))
            .await
            .map_err(|_| AgentError::ProcessStartFailed)??;
    read_once(cmd, Some(request)).await
}

async fn read_once(cmd: Command, request: Option<Vec<u8>>) -> Result<Vec<u8>, AgentError> {
    use AgentError::ProcessFailed;
    let mut tree = ProcessTree::spawn(cmd)?;
    let child = tree.child.inner_mut();
    let mut output = child.stdout().take().ok_or(ProcessFailed)?.take(MAX_LINE);
    let mut bytes = Vec::new();
    let read = async {
        if let Some(request) = request {
            let mut input = child.stdin().take().ok_or(ProcessFailed)?;
            input.write_all(&request).await.map_err(|_| ProcessFailed)?;
        }
        output
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| ProcessFailed)?;
        if output.limit() == 0 {
            return Err(AgentError::EventTooLarge);
        }
        if !child.wait().await.map_err(|_| ProcessFailed)?.success() {
            return Err(ProcessFailed);
        }
        Ok(bytes)
    };
    let result = tokio::time::timeout(Duration::from_secs(6), read)
        .await
        .unwrap_or(Err(AgentError::ProcessTimeout));
    if result.is_ok() {
        tree.armed = false;
    } else {
        tree.terminate();
        let _ = tree.child.inner_mut().wait().await;
    }
    result
}

pub async fn run(
    directory: PathBuf,
    job: Job,
    profile: Option<PathBuf>,
    mut cancel: watch::Receiver<bool>,
    emit: impl FnMut(Frame) -> bool,
) -> Result<(), AgentError> {
    // A cancelled blocking lookup may finish, but must never launch a child.
    let ((cmd, _extension), job) = tokio::select! {
        biased;
        _ = cancel.changed() => return Err(AgentError::Stopped),
        prepared = tokio::task::spawn_blocking(move || {
            executable::command(&directory, &job, profile.as_deref()).map(|cmd| (cmd, job))
        }) => prepared.map_err(|_| AgentError::ProcessStartFailed)??,
    };
    execute(cmd, job, cancel, emit).await
}

async fn execute(
    cmd: Command,
    job: Job,
    mut cancel: watch::Receiver<bool>,
    mut emit: impl FnMut(Frame) -> bool,
) -> Result<(), AgentError> {
    use AgentError::{ProcessFailed, Stopped};
    if *cancel.borrow() {
        return Err(Stopped);
    }
    let interactive = matches!(job, Job::Interactive(..));
    let cwd = if interactive {
        let path = cmd
            .as_std()
            .get_current_dir()
            .and_then(|path| path.to_str());
        Some(path.ok_or(AgentError::FolderUnavailable)?.to_owned())
    } else {
        None
    };
    let mut tools = match &job {
        Job::Interactive(Interactive::Kipivo(access), _) => Some(tools::Session::new(
            cmd.as_std().get_current_dir().ok_or(ProcessFailed)?.into(),
            *access,
        )),
        _ => None,
    };
    let mut process = ProcessTree::spawn(cmd)?;
    let exchange = async {
        let native = tools.is_some();
        let (requests, receiver) = mpsc::channel(2);
        let (replies, mut results) = mpsc::channel(1);
        let sidecars = async {
            if let Some(session) = &mut tools {
                session.serve(receiver, replies).await?;
            }
            Ok(())
        };
        let launcher = process.child.inner_mut();
        let mut stdin = launcher.stdin().take().ok_or(ProcessFailed)?;
        let stdout = launcher.stdout().take().ok_or(ProcessFailed)?;
        if let Some(cwd) = cwd
            && !emit(Frame::Ready { cwd })
        {
            return Err(Stopped);
        }

        // Neither a full stdin pipe nor a worker holding stdout open can block
        // the opposite direction or prevent us detecting a failed launcher.
        let write = async move {
            match job {
                Job::Once { input, .. } => stdin
                    .write_all(input.as_bytes())
                    .await
                    .map_err(|_| ProcessFailed),
                Job::Interactive(_, mut input) => {
                    loop {
                        let mut line = tokio::select! {
                            incoming = input.recv() => {
                                let value = incoming.ok_or(Stopped)?;
                                // A WebView write can never impersonate a private tool reply.
                                if native && value.starts_with(tools::PREFIX) {
                                    return Err(ProcessFailed);
                                }
                                value
                            }
                            Some(reply) = results.recv(), if native => reply,
                        };
                        line.push('\n');
                        stdin
                            .write_all(line.as_bytes())
                            .await
                            .map_err(|_| ProcessFailed)?;
                    }
                }
            }
        };
        let read = async {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut line = String::new();
                let count = (&mut reader)
                    .take(MAX_LINE)
                    .read_line(&mut line)
                    .await
                    .map_err(|_| ProcessFailed)?;
                if count == 0 {
                    return if interactive {
                        Err(ProcessFailed)
                    } else {
                        Ok(())
                    };
                }
                if count as u64 == MAX_LINE {
                    return Err(AgentError::EventTooLarge);
                }
                if line.ends_with('\n') {
                    line.pop();
                    if line.ends_with('\r') {
                        line.pop();
                    }
                }
                if native && line.starts_with(tools::PREFIX) {
                    requests.try_send(line).map_err(|_| ProcessFailed)?;
                } else if !emit(Frame::Stdout { line }) {
                    return Err(Stopped);
                }
            }
        };
        let exit = async {
            let status = launcher.wait().await.map_err(|_| ProcessFailed)?;
            if interactive || !status.success() {
                return Err(ProcessFailed);
            }
            Ok(())
        };
        tokio::try_join!(write, read, exit, sidecars).map(|_| ())
    };
    let result = tokio::select! {
        biased;
        _ = cancel.changed() => Err(Stopped),
        _ = sleep(DEADLINE), if !interactive => Err(AgentError::ProcessTimeout),
        result = exchange => result,
    };
    if result.is_ok() {
        process.armed = false;
    } else {
        process.terminate();
        let _ = process.child.inner_mut().wait().await;
    }
    if let Some(mut session) = tools {
        session.close().await;
    }
    result
}

// Keep the group or job alive independently of the launcher's exit status.
struct ProcessTree {
    child: Box<dyn ChildWrapper>,
    armed: bool,
}

impl ProcessTree {
    fn spawn(cmd: Command) -> Result<Self, AgentError> {
        let mut command = CommandWrap::from(cmd);
        command.wrap(KillOnDrop);
        #[cfg(unix)]
        command.wrap(process_wrap::tokio::ProcessGroup::leader());
        #[cfg(windows)]
        command
            .wrap(process_wrap::tokio::CreationFlags(0x08000000)) // CREATE_NO_WINDOW
            .wrap(process_wrap::tokio::JobObject);
        Ok(Self {
            child: command
                .spawn()
                .map_err(|_| AgentError::ProcessStartFailed)?,
            armed: true,
        })
    }

    fn terminate(&mut self) {
        if std::mem::take(&mut self.armed) && self.child.start_kill().is_err() {
            let _ = self.child.inner_mut().start_kill();
        }
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        self.terminate();
    }
}

#[cfg(test)]
mod tests;
