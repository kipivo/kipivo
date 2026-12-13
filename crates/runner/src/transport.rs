//! One authenticated local controller at a time. The execution state and PTYs
//! belong to this process, so a broken client connection is not a shutdown.
use crate::{RunnerConfig, runtime::Runtime};
use crossbeam_channel::{Sender, bounded, select_biased};
use interprocess::local_socket::{GenericFilePath, ListenerOptions, prelude::*};
use kipivo_wire::{
    CoreToRunnerMessage as In, RUNNER_PROTOCOL_VERSION, RunnerCapability, RunnerFrame,
    RunnerRequest, RunnerToCoreMessage as Out,
};
use std::{
    collections::VecDeque,
    fs::File,
    io::{self, BufRead, BufReader, Read, Write},
    thread,
    time::{Duration, Instant},
};

type Writer = Box<dyn Write + Send>;
enum Input {
    Attach(Writer),
    Request(RunnerRequest),
    Detach,
    End,
}

fn hello(cfg: &RunnerConfig) -> Out {
    Out::RunnerHello {
        protocol_version: RUNNER_PROTOCOL_VERSION,
        min_supported_version: RUNNER_PROTOCOL_VERSION,
        runner_id: cfg.runner_id.clone(),
        runner_version: env!("CARGO_PKG_VERSION").into(),
        max_concurrency: cfg.max_concurrency,
        capabilities: vec![
            RunnerCapability::Worktree,
            RunnerCapability::Directory,
            RunnerCapability::Checks,
            RunnerCapability::Merge,
            RunnerCapability::Checkpoint,
            RunnerCapability::Pty,
            RunnerCapability::BotSandbox,
        ],
    }
}
fn serve(path: String, secret: String, tx: Sender<Input>) -> io::Result<()> {
    let listener = ListenerOptions::new()
        .name(path.to_fs_name::<GenericFilePath>()?)
        .create_sync()?;
    for stream in listener.incoming() {
        let stream = stream?;
        #[cfg(unix)]
        {
            stream.set_recv_timeout(Some(Duration::from_secs(5)))?;
            stream.set_send_timeout(Some(Duration::from_secs(5)))?;
        }
        let write = interprocess::TryClone::try_clone(&stream)?;
        let read = stream;
        let mut reader = BufReader::new(read);
        let mut proof = String::new();
        if reader.by_ref().take(128).read_line(&mut proof).is_err() || proof.trim() != secret {
            continue;
        }
        #[cfg(unix)]
        reader.get_ref().set_recv_timeout(None)?;
        if tx.send(Input::Attach(Box::new(write))).is_err() {
            break;
        }
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let Ok(req) = serde_json::from_str(&line) else {
                break;
            };
            if tx.send(Input::Request(req)).is_err() {
                return Ok(());
            }
        }
        if tx.send(Input::Detach).is_err() {
            break;
        }
    }
    Ok(())
}
fn read_stdio(tx: Sender<Input>) {
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        if let Ok(message) = serde_json::from_str(&line)
            && tx
                .send(Input::Request(RunnerRequest::Request {
                    request_id: String::new(),
                    message,
                }))
                .is_err()
        {
            return;
        }
    }
}
struct Connection {
    writer: Option<Writer>,
    journal: VecDeque<(u64, Out)>,
    seen: VecDeque<String>,
    seq: u64,
    local: bool,
    idle: Option<Instant>,
}
impl Connection {
    fn write(&mut self, frame: &RunnerFrame) {
        if let Some(w) = self.writer.as_mut() {
            let line = match frame {
                RunnerFrame::Event { message, .. } if !self.local => serde_json::to_string(message),
                _ => serde_json::to_string(frame),
            };
            if let Ok(line) = line
                && writeln!(w, "{line}").and_then(|()| w.flush()).is_err()
            {
                self.disconnect();
            }
        }
    }
    fn disconnect(&mut self) {
        self.writer = None;
        self.idle = Some(Instant::now());
    }
    fn forward(&mut self, runtime: &mut Runtime, event: Out) {
        if let Out::PtyExited { pty_id, .. } = &event {
            runtime.ptys.close(pty_id);
        }
        self.event(event);
    }

    fn receive(
        &mut self,
        input: Input,
        cfg: &RunnerConfig,
        runtime: &mut Runtime,
        events: &crossbeam_channel::Receiver<Out>,
    ) -> bool {
        match input {
            Input::Attach(writer) => {
                self.writer = Some(writer);
                self.idle = None;
                self.event(hello(cfg));
                for request_id in self.seen.clone() {
                    self.write(&RunnerFrame::Received { request_id });
                }
                for (seq, message) in self.journal.clone() {
                    self.write(&RunnerFrame::Event { seq, message });
                }
            }
            Input::Request(RunnerRequest::Confirm { seq }) => {
                while self.journal.front().is_some_and(|(n, _)| *n <= seq) {
                    self.journal.pop_front();
                }
            }
            Input::Request(RunnerRequest::Request {
                request_id,
                message,
            }) => {
                let shutdown = matches!(message, In::RunnerShutdown { .. });
                // Only durable operations can be retried with the same identifier.
                if !self.seen.contains(&request_id) {
                    if self.local && request_id.starts_with("outbox:") {
                        if self.seen.len() == 4096 {
                            self.seen.pop_front();
                        }
                        self.seen.push_back(request_id.clone());
                    }
                    if !shutdown {
                        runtime.handle(message);
                    }
                }
                // Synchronous responses (snapshots and inventory) precede their barrier.
                while let Ok(event) = events.try_recv() {
                    self.forward(runtime, event);
                }
                if self.local {
                    self.write(&RunnerFrame::Received { request_id });
                }
                return shutdown;
            }
            Input::Detach => self.disconnect(),
            Input::End => return true,
        }
        false
    }

    fn event(&mut self, message: Out) {
        // Never keep model/tool output, terminal bytes or prompts in the replay queue.
        let mut seq = 0;
        if self.local
            && matches!(
                message,
                Out::ExecutionAccepted { .. }
                    | Out::ExecutionCompleted { .. }
                    | Out::ExecutionEvent { .. }
                    | Out::CheckpointCreated { .. }
                    | Out::CheckpointRestored { .. }
                    | Out::PtyExited { .. }
            )
        {
            self.seq += 1;
            seq = self.seq;
            self.journal.push_back((seq, message.clone()));
        }
        self.write(&RunnerFrame::Event { seq, message });
    }
}
pub fn run(cfg: RunnerConfig) {
    let path = std::env::args().skip_while(|s| s != "--listen").nth(1);
    let local = path.is_some();
    let (tx, input) = bounded(256);
    let mut conn = Connection {
        writer: None,
        journal: VecDeque::new(),
        seen: VecDeque::new(),
        seq: 0,
        local,
        idle: Some(Instant::now()),
    };
    let _lease = if let Some(path) = path {
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(cfg.state_dir.join("run/runner.lock"))
            .expect("runner lease");
        lock.try_lock().expect("runner already active");
        let mut secret = String::new();
        io::stdin()
            .read_line(&mut secret)
            .expect("controller credential");
        let secret = secret.trim().to_owned();
        assert!(secret.len() == 64);
        thread::spawn(move || {
            let _ = serve(path, secret, tx.clone());
            let _ = tx.send(Input::End);
        });
        Some(lock)
    } else {
        conn.writer = Some(Box::new(io::stdout()));
        conn.idle = None;
        conn.event(hello(&cfg));
        thread::spawn(move || {
            read_stdio(tx.clone());
            let _ = tx.send(Input::End);
        });
        None
    };
    let (control, events) = bounded(512);
    let (data, bytes) = bounded(128);
    let mut runtime = Runtime::new(&cfg, control, data);

    loop {
        if conn
            .idle
            .is_some_and(|i| i.elapsed() > Duration::from_secs(300))
            && (!cfg.state_dir.exists()
                || (!runtime.ptys.has_sessions() && runtime.workers.is_empty()))
        {
            break;
        }
        select_biased! {
            recv(events) -> event => if let Ok(event) = event {
                conn.forward(&mut runtime, event);
            },
            recv(runtime.workers.done) -> done => if let Ok(done) = done {
                runtime.complete(done);
            },
            recv(input) -> input => {
                let Ok(input) = input else {break};
                if conn.receive(input, &cfg, &mut runtime, &events) {break}
            },
            recv(bytes) -> chunk => if let Ok(chunk) = chunk {conn.event(chunk)},
            default(Duration::from_secs(1)) => {}
        }
    }
    runtime.shutdown();
}
