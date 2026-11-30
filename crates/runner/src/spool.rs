use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;

use crate::wire::Event;
use crate::{state::atomic_write, terminal_log::TerminalLog};

pub(crate) const BATCH_SIZE: usize = 20;

#[derive(Clone)]
pub(crate) struct Events {
    pub(crate) spool: Arc<Mutex<Spool>>,
    pub(crate) ready: Arc<Notify>,
    pub(crate) terminal: TerminalLog,
}

impl Events {
    pub(crate) fn emit(&self, kind: &str, payload: Value) -> Result<()> {
        self.spool
            .lock()
            .expect("event spool lock")
            .emit(kind, payload)?;
        self.ready.notify_one();
        Ok(())
    }
}

pub(crate) struct Spool {
    path: PathBuf,
    acked: u32,
    pending: VecDeque<Event>,
}

impl Spool {
    pub(crate) fn open(path: PathBuf) -> Result<Self> {
        let mut spool = Self {
            path,
            acked: 0,
            pending: VecDeque::new(),
        };
        let text = match fs::read(&spool.path) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(spool),
            Err(error) => return Err(error.into()),
        };
        // An interrupted append may leave an incomplete last line.
        let complete = text
            .iter()
            .rposition(|byte| *byte == b'\n')
            .map_or(0, |end| end + 1);
        if complete < text.len() {
            OpenOptions::new()
                .write(true)
                .open(&spool.path)?
                .set_len(complete as u64)?;
        }
        let mut lines = text[..complete].split_terminator_lines();
        if let Some(first) = lines.next() {
            if let Ok(cursor) = serde_json::from_slice::<u32>(first) {
                spool.acked = cursor;
            } else {
                spool.pending.push_back(serde_json::from_slice(first)?);
            }
        }
        for line in lines {
            spool.pending.push_back(serde_json::from_slice(line)?);
        }
        Ok(spool)
    }

    pub(crate) fn emit(&mut self, kind: &str, payload: Value) -> Result<()> {
        let seq = self
            .last_seq()
            .checked_add(1)
            .filter(|n| *n <= i32::MAX as u32)
            .context("event sequence exhausted")?;
        let event = Event {
            seq,
            kind: kind.into(),
            payload,
        };
        let mut line = serde_json::to_vec(&event)?;
        line.push(b'\n');
        let mut file = OpenOptions::new()
            .create(true)
            .mode(0o600)
            .append(true)
            .open(&self.path)?;
        file.write_all(&line)?;
        file.sync_data()?;
        self.pending.push_back(event);
        Ok(())
    }

    pub(crate) fn acked(&self) -> u32 {
        self.acked
    }

    pub(crate) fn last_seq(&self) -> u32 {
        self.pending.back().map_or(self.acked, |event| event.seq)
    }

    pub(crate) fn after(&self, cursor: u32) -> Vec<Event> {
        self.pending
            .iter()
            .filter(|event| event.seq > cursor)
            .take(BATCH_SIZE)
            .cloned()
            .collect()
    }

    pub(crate) fn acknowledge(&mut self, seq: u32) -> Result<()> {
        if seq <= self.acked {
            return Ok(());
        }
        ensure!(
            seq <= self.last_seq(),
            "server acknowledged unwritten events"
        );
        // Store the cursor and remainder in one rename so an empty spool retains its sequence.
        let mut data = Vec::new();
        writeln!(&mut data, "{seq}")?;
        for event in self.pending.iter().filter(|event| event.seq > seq) {
            serde_json::to_writer(&mut data, event)?;
            data.push(b'\n');
        }
        atomic_write(&self.path, &data)?;
        while self.pending.front().is_some_and(|event| event.seq <= seq) {
            self.pending.pop_front();
        }
        self.acked = seq;
        Ok(())
    }
}

trait Lines {
    fn split_terminator_lines(&self) -> impl Iterator<Item = &[u8]>;
}
impl Lines for [u8] {
    fn split_terminator_lines(&self) -> impl Iterator<Item = &[u8]> {
        self.split(|byte| *byte == b'\n')
            .take_while(|line| !line.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reopens_and_replays_only_unacknowledged_events_in_batches() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("events.jsonl");
        let mut spool = Spool::open(path.clone())?;
        for number in 1..=25 {
            spool.emit("step", json!({"number": number}))?;
        }
        assert_eq!(spool.after(0).last().unwrap().seq, 20);
        spool.acknowledge(3)?;
        OpenOptions::new()
            .append(true)
            .open(&path)?
            .write_all(b"{partial")?;
        let mut spool = Spool::open(path.clone())?;
        assert_eq!(spool.acked(), 3);
        assert_eq!(
            spool
                .after(3)
                .iter()
                .map(|event| event.seq)
                .collect::<Vec<_>>(),
            (4..=23).collect::<Vec<_>>()
        );
        assert_eq!(spool.after(23).len(), 2);
        assert!(spool.acknowledge(26).is_err());
        spool.acknowledge(25)?;
        let mut spool = Spool::open(path)?;
        spool.acknowledge(22)?;
        assert_eq!(spool.acked(), 25);
        spool.emit("done", json!(null))?;
        assert_eq!(spool.after(25)[0].seq, 26);
        Ok(())
    }
}
