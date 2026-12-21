//! A local shell with raw, independent input and output. No agent protocol.
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::{
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex},
};

const CHUNK: usize = 16 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TerminalError {
    TerminalUnavailable,
    TerminalClosed,
    TerminalLimit,
    TerminalInvalidInput,
}

use TerminalError::{TerminalClosed, TerminalInvalidInput, TerminalUnavailable};

#[derive(Clone, Copy, serde::Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(deny_unknown_fields)]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}

impl Size {
    fn checked(self) -> Result<PtySize, TerminalError> {
        if !(1..=1000).contains(&self.cols) || !(1..=500).contains(&self.rows) {
            return Err(TerminalInvalidInput);
        }
        Ok(PtySize {
            cols: self.cols,
            rows: self.rows,
            pixel_width: 0,
            pixel_height: 0,
        })
    }
}

// A pending read or write must not keep the child alive or prevent a close.
#[derive(Clone)]
pub struct TerminalIo {
    reader: Arc<Mutex<Box<dyn Read + Send>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
}

impl TerminalIo {
    pub fn read(&self) -> Result<Vec<u8>, TerminalError> {
        let mut reader = self.reader.try_lock().map_err(|_| TerminalInvalidInput)?;
        let mut buffer = vec![0; CHUNK];
        let count = loop {
            match reader.read(&mut buffer) {
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                result => break result.map_err(|_| TerminalClosed)?,
            }
        };
        buffer.truncate(count);
        Ok(buffer)
    }

    pub fn write(&self, data: &[u8]) -> Result<(), TerminalError> {
        if data.is_empty() || data.len() > CHUNK {
            return Err(TerminalInvalidInput);
        }
        let mut writer = self.writer.try_lock().map_err(|_| TerminalInvalidInput)?;
        writer
            .write_all(data)
            .and_then(|()| writer.flush())
            .map_err(|_| TerminalClosed)
    }
}

pub struct Terminal {
    master: Box<dyn MasterPty + Send>,
    io: TerminalIo,
    // Keep this last. On macOS an exiting shell can wait for unread output
    // until the master descriptors close, so reaping must follow their drop.
    child: Reap,
}

struct Reap(Box<dyn Child + Send + Sync>);

impl Drop for Reap {
    fn drop(&mut self) {
        let _ = self.0.wait();
    }
}

impl Terminal {
    pub fn open(directory: &Path, size: Size) -> Result<Self, TerminalError> {
        // Only the OS/user environment selects the shell. Never accept a program,
        // arguments, environment variables or a working directory from the page.
        let cmd = CommandBuilder::new_default_prog();
        if !Path::new(&cmd.get_shell()).is_absolute() {
            return Err(TerminalUnavailable);
        }
        Self::spawn(directory, size, cmd)
    }

    fn spawn(directory: &Path, size: Size, mut cmd: CommandBuilder) -> Result<Self, TerminalError> {
        let size = size.checked()?;
        if !directory.is_absolute() || !directory.is_dir() {
            return Err(TerminalUnavailable);
        }
        #[cfg(windows)]
        let directory = dunce::simplified(directory);
        cmd.cwd(directory);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        let pair = native_pty_system()
            .openpty(size)
            .map_err(|_| TerminalUnavailable)?;
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|_| TerminalUnavailable)?;
        let writer = pair.master.take_writer().map_err(|_| TerminalUnavailable)?;
        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|_| TerminalUnavailable)?;
        Ok(Self {
            child: Reap(child),
            master: pair.master,
            io: TerminalIo {
                reader: Arc::new(Mutex::new(reader)),
                writer: Arc::new(Mutex::new(writer)),
            },
        })
    }

    pub fn io(&self) -> TerminalIo {
        self.io.clone()
    }

    pub fn resize(&self, size: Size) -> Result<(), TerminalError> {
        self.master
            .resize(size.checked()?)
            .map_err(|_| TerminalClosed)
    }

    #[cfg(unix)]
    fn hang_up(&self) -> bool {
        use rustix::process::{Pid, Signal, getpgrp, getsid, kill_process_group};

        // portable-pty starts a fresh session. Keep the leader unreaped until
        // after signalling its group so that its PID cannot be recycled.
        let Some(shell) = self
            .child
            .0
            .process_id()
            .and_then(|id| Pid::from_raw(id as i32))
        else {
            return false;
        };
        if shell == Pid::INIT || shell == getpgrp() {
            return false;
        }
        let foreground = self
            .master
            .process_group_leader()
            .and_then(Pid::from_raw)
            .filter(|group| *group != shell && *group != Pid::INIT);
        let signal_groups = |signal| {
            if let Some(job) = foreground
                && getsid(Some(job)) == Ok(shell)
            {
                let _ = kill_process_group(job, signal);
            }
            kill_process_group(shell, signal)
        };
        let _ = signal_groups(Signal::HUP);
        std::thread::sleep(std::time::Duration::from_millis(75));
        signal_groups(Signal::KILL).is_ok()
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        // Signal before dropping the PTY writer, whose EOF sequence can include a newline.
        if matches!(self.child.0.try_wait(), Ok(Some(_))) {
            return;
        }
        #[cfg(unix)]
        if self.hang_up() {
            return;
        }
        let _ = self.child.0.kill();
    }
}

#[cfg(all(test, unix))]
mod tests;
