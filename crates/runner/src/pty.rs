use crossbeam_channel::Sender;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::num::NonZeroU16;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use kipivo_wire::{PtySignal, RunnerToCoreMessage};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};

struct ManagedPty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    vt: Arc<Mutex<VtState>>,
}

struct VtState {
    parser: vt100::Parser,
    seq: u64,
}

pub struct PtyManager {
    sessions: HashMap<String, ManagedPty>,
    tx: Sender<RunnerToCoreMessage>,
    control: Sender<RunnerToCoreMessage>,
}

fn dimensions(rows: u16, cols: u16) -> Result<(NonZeroU16, NonZeroU16), String> {
    if rows > 4096 || cols > 4096 {
        return Err("PTY dimensions exceed limit".into());
    }
    let rows = NonZeroU16::new(rows).ok_or("PTY rows must be positive")?;
    let cols = NonZeroU16::new(cols).ok_or("PTY columns must be positive")?;
    Ok((rows, cols))
}

impl PtyManager {
    pub fn new(tx: Sender<RunnerToCoreMessage>, control: Sender<RunnerToCoreMessage>) -> Self {
        Self {
            sessions: HashMap::new(),
            tx,
            control,
        }
    }

    pub fn open(
        &mut self,
        pty_id: String,
        cwd: &Path,
        cols: u16,
        rows: u16,
        command: Option<Vec<String>>,
    ) -> Result<(), String> {
        let (rows, cols) = dimensions(rows, cols)?;
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: rows.get(),
                cols: cols.get(),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| format!("failed to open PTY: {err}"))?;

        let mut cmd = match command {
            Some(parts) if !parts.is_empty() => {
                let mut builder = CommandBuilder::new(&parts[0]);
                for arg in &parts[1..] {
                    builder.arg(arg);
                }
                builder
            }
            _ => {
                #[cfg(windows)]
                let shell = "cmd.exe".to_string();
                #[cfg(not(windows))]
                let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
                CommandBuilder::new(shell)
            }
        };
        cmd.cwd(cwd);

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|err| format!("failed to spawn PTY command: {err}"))?;
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|err| format!("failed to clone PTY reader: {err}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|err| format!("failed to take PTY writer: {err}"))?;

        let vt = Arc::new(Mutex::new(VtState {
            parser: vt100::Parser::new(rows, cols, 1000),
            seq: 0,
        }));

        let vt_reader = Arc::clone(&vt);
        let tx = self.tx.clone();
        let control = self.control.clone();
        let pty_id_clone = pty_id.clone();

        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = &buf[..n];
                        let seq = {
                            let mut guard = vt_reader
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                            guard.parser.process(chunk);
                            guard.seq += 1;
                            guard.seq
                        };
                        let _ = tx.try_send(RunnerToCoreMessage::PtyData {
                            pty_id: pty_id_clone.clone(),
                            seq,
                            data_base64: BASE64.encode(chunk),
                        });
                    }
                    Err(_) => break,
                }
            }
            let _ = control.send(RunnerToCoreMessage::PtyExited {
                pty_id: pty_id_clone,
                exit_code: Some(0),
                signal: None,
            });
        });

        self.sessions.insert(
            pty_id,
            ManagedPty {
                master: pair.master,
                writer,
                child,
                vt,
            },
        );
        Ok(())
    }

    pub fn write(&mut self, pty_id: &str, data_base64: &str) -> Result<(), String> {
        let session = self
            .sessions
            .get_mut(pty_id)
            .ok_or_else(|| format!("unknown PTY: {pty_id}"))?;
        let bytes = BASE64
            .decode(data_base64)
            .map_err(|err| format!("invalid base64 for PTY write: {err}"))?;
        session
            .writer
            .write_all(&bytes)
            .map_err(|err| format!("failed to write to PTY: {err}"))?;
        session
            .writer
            .flush()
            .map_err(|err| format!("failed to flush PTY: {err}"))?;
        Ok(())
    }

    pub fn resize(&mut self, pty_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let session = self
            .sessions
            .get_mut(pty_id)
            .ok_or_else(|| format!("unknown PTY: {pty_id}"))?;
        let (rows, cols) = dimensions(rows, cols)?;
        session
            .master
            .resize(PtySize {
                rows: rows.get(),
                cols: cols.get(),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|err| format!("failed to resize PTY: {err}"))?;
        let mut guard = session
            .vt
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.parser.set_size(rows, cols);
        Ok(())
    }

    pub fn signal(&mut self, pty_id: &str, signal: PtySignal) -> Result<(), String> {
        let session = self
            .sessions
            .get_mut(pty_id)
            .ok_or_else(|| format!("unknown PTY: {pty_id}"))?;
        match signal {
            PtySignal::SigInt => {
                session
                    .writer
                    .write_all(&[0x03])
                    .map_err(|err| format!("failed to send Ctrl-C: {err}"))?;
                let _ = session.writer.flush();
            }
            PtySignal::SigTerm | PtySignal::SigKill => {
                session
                    .child
                    .kill()
                    .map_err(|err| format!("failed to kill PTY child: {err}"))?;
            }
        }
        Ok(())
    }

    pub fn snapshot(&self, pty_id: &str) -> Result<RunnerToCoreMessage, String> {
        let session = self
            .sessions
            .get(pty_id)
            .ok_or_else(|| format!("unknown PTY: {pty_id}"))?;
        let guard = session
            .vt
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let screen = guard.parser.screen();
        let (rows, cols) = screen.size();
        let (cursor_row, cursor_col) = screen.cursor_position();
        Ok(RunnerToCoreMessage::PtySnapshot {
            pty_id: pty_id.to_string(),
            cols: cols.get(),
            rows: rows.get(),
            cursor_row,
            cursor_col,
            screen_text: screen.contents(),
            seq: guard.seq,
        })
    }

    pub fn close(&mut self, pty_id: &str) {
        if let Some(mut session) = self.sessions.remove(pty_id) {
            #[cfg(unix)]
            {
                use nix::{
                    sys::signal::{Signal, killpg},
                    unistd::Pid,
                };
                // portable-pty starts a new session. Stop foreground jobs as well as the shell.
                if let Some(group) = session
                    .master
                    .process_group_leader()
                    .filter(|g| *g > 1 && *g != nix::unistd::getpgrp().as_raw())
                {
                    let _ = killpg(Pid::from_raw(group), Signal::SIGKILL);
                }
            }
            let _ = session.child.kill();
            let _ = session.child.wait();
        }
    }

    pub fn retain(&mut self, ids: &[String]) {
        let orphaned: Vec<_> = self
            .sessions
            .keys()
            .filter(|id| !ids.contains(id))
            .cloned()
            .collect();
        for id in orphaned {
            self.close(&id);
        }
    }

    pub fn has_sessions(&self) -> bool {
        !self.sessions.is_empty()
    }

    pub fn shutdown_all(&mut self) {
        let ids: Vec<String> = self.sessions.keys().cloned().collect();
        for id in ids {
            self.close(&id);
        }
    }
}
