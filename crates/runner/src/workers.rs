use crate::spool::ExecutionRecord;
use crossbeam_channel::{Receiver, Sender, bounded};
use kipivo_wire::RunnerToCoreMessage;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::thread;

pub enum Output {
    Checkpoint(String, String, RunnerToCoreMessage),
    Prepared(ExecutionRecord),
    Message(RunnerToCoreMessage),
    Event(&'static str, serde_json::Value),
}
type Task = Box<dyn FnOnce() -> Output + Send>;
struct Job {
    id: String,
    run: Task,
}
pub struct Active {
    pub stop: Arc<AtomicBool>,
    pub cancel: bool,
    pub release: bool,
    path: PathBuf,
}
pub struct Workers {
    active: HashMap<String, Active>,
    queue: Sender<Job>,
    pub done: Receiver<(String, Output)>,
    limit: usize,
}
impl Workers {
    pub fn new(limit: u16) -> Self {
        let (queue, rx) = bounded::<Job>(limit.into());
        let (tx, done) = bounded(limit.into());
        for _ in 0..limit {
            let (rx, tx) = (rx.clone(), tx.clone());
            thread::spawn(move || {
                while let Ok(job) = rx.recv() {
                    let result = (job.run)();
                    if tx.send((job.id, result)).is_err() {
                        break;
                    }
                }
            });
        }
        Self {
            active: HashMap::new(),
            queue,
            done,
            limit: limit.into(),
        }
    }
    pub fn available(&self, id: &str, path: &std::path::Path) -> bool {
        self.active.len() < self.limit
            && !self.active.contains_key(id)
            && !self.active.values().any(|a| a.path == path)
    }
    pub fn submit(
        &mut self,
        id: String,
        path: PathBuf,
        timeout: Option<u64>,
        run: impl FnOnce(&AtomicBool) -> Output + Send + 'static,
    ) {
        let stop = Arc::new(AtomicBool::new(false));
        self.active.insert(
            id.clone(),
            Active {
                stop: stop.clone(),
                cancel: false,
                release: false,
                path,
            },
        );
        let job = Job {
            id,
            run: Box::new(move || {
                crate::process::with_budget(stop.clone(), timeout.unwrap_or(120_000), || run(&stop))
            }),
        };
        self.queue.send(job).expect("worker pool closed");
    }
    pub fn finish(&mut self, id: &str) -> Active {
        self.active
            .remove(id)
            .expect("worker completion without job")
    }
    pub fn interrupt(&mut self, id: &str, cancel: bool) -> bool {
        if let Some(active) = self.active.get_mut(id) {
            active.stop.store(true, Ordering::Release);
            active.cancel |= cancel;
            active.release = true;
            true
        } else {
            false
        }
    }
    pub fn stop(&mut self) {
        for active in self.active.values() {
            active.stop.store(true, Ordering::Release);
        }
    }
    pub fn is_empty(&self) -> bool {
        self.active.is_empty()
    }
}
