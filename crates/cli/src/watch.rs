use anyhow::Result;
use std::time::Duration;
use tokio::{
    sync::mpsc,
    task::JoinHandle,
    time::{self, Interval, MissedTickBehavior},
};

use crate::rpc::Rpc;

pub struct Watch {
    stream: JoinHandle<()>,
    wake: mpsc::Receiver<()>,
    polls: Interval,
}

impl Watch {
    pub fn new(rpc: &Rpc, topic: String) -> Self {
        let (signal, wake) = mpsc::channel(1);
        let rpc = rpc.clone();
        let stream = tokio::spawn(async move {
            let mut delay = 1;
            loop {
                if let Ok(mut response) = rpc.stream(&topic).await {
                    let _ = signal.try_send(());
                    delay = 1;
                    let mut parser = Sse::default();
                    while let Ok(Some(chunk)) = response.chunk().await {
                        if parser.feed(&chunk, &topic) {
                            let _ = signal.try_send(());
                        }
                    }
                }
                time::sleep(Duration::from_secs(delay)).await;
                delay = (delay * 2).min(30);
            }
        });
        let interval = Duration::from_secs(5);
        let mut polls = time::interval_at(time::Instant::now() + interval, interval);
        polls.set_missed_tick_behavior(MissedTickBehavior::Skip);
        Self {
            stream,
            wake,
            polls,
        }
    }

    pub async fn next(&mut self) {
        tokio::select! {
            _ = self.wake.recv() => {}
            _ = self.polls.tick() => {}
        }
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.stream.abort();
    }
}

#[derive(Default)]
struct Sse {
    line: Vec<u8>,
    event: bool,
    matching: bool,
}

impl Sse {
    fn feed(&mut self, bytes: &[u8], topic: &str) -> bool {
        let mut changed = false;
        for &byte in bytes {
            if byte == b'\n' {
                let line = self.line.strip_suffix(b"\r").unwrap_or(&self.line);
                if line.is_empty() {
                    changed |= self.event && self.matching;
                    self.event = false;
                    self.matching = false;
                } else if let Some(event) = line.strip_prefix(b"event:") {
                    self.event = event.trim_ascii_start() == b"invalidate";
                } else if let Some(data) = line.strip_prefix(b"data:") {
                    self.matching = data.trim_ascii_start() == topic.as_bytes();
                }
                self.line.clear();
            } else if self.line.len() < 1024 {
                self.line.push(byte);
            }
        }
        changed
    }
}

pub async fn interruptible(operation: impl Future<Output = Result<()>>) -> Result<()> {
    tokio::select! {
        result = operation => result,
        signal = tokio::signal::ctrl_c() => Ok(signal?),
    }
}

/// Retry read-only RPCs while a watched stream or its polling connection recovers.
pub async fn read<T, F>(mut request: impl FnMut() -> F) -> Result<T>
where
    F: Future<Output = Result<T>>,
{
    let mut delay = 1;
    loop {
        match request().await {
            Err(error) if super::rpc::transient(&error) && delay <= 16 => {
                if delay == 1 {
                    eprintln!("Control plane unavailable. Reconnecting progress updates.");
                }
                time::sleep(Duration::from_secs(delay)).await;
                delay *= 2;
            }
            result => return result,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_only_complete_matching_invalidations_across_chunks() {
        let mut parser = Sse::default();
        assert!(!parser.feed(b": connected\n\nevent: inval", "run:id"));
        assert!(!parser.feed(b"idate\r\ndata: run:id\r", "run:id"));
        assert!(parser.feed(b"\n\r\n", "run:id"));
        assert!(!parser.feed(b"event: invalidate\ndata: run:other\n\n", "run:id"));
    }
}
