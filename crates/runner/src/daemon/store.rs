use super::{Daemon, Run};
use crate::{
    approvals::Approvals,
    executor::AgentExecutor,
    job::Outcome,
    logging::Logger,
    spool::{Events, Spool},
    state::{Home, ProjectKind, atomic_write},
    wire::{ExecutionError, valid_id},
};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio::sync::Notify;

#[derive(Serialize, Deserialize)]
pub(super) struct Record {
    pub(super) project: Option<String>,
    #[serde(default)]
    pub(super) project_kind: ProjectKind,
    pub(super) base_sha: Option<String>,
    pub(super) subject: String,
    pub(super) outcome: Option<Outcome>,
    #[serde(default)]
    pub(super) cleanup: bool,
}

pub(super) fn private_run_dir(path: &Path) -> Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

impl Run {
    pub(super) fn open(directory: PathBuf, record: Record, ready: Arc<Notify>) -> Result<Self> {
        Ok(Self {
            events: Events {
                spool: Arc::new(Mutex::new(Spool::open(directory.join("events.jsonl"))?)),
                ready,
                terminal: Default::default(),
            },
            directory,
            record,
            worker: None,
        })
    }

    pub(super) fn save(&self) -> Result<()> {
        atomic_write(
            &self.directory.join("run.json"),
            &serde_json::to_vec(&self.record)?,
        )
    }
}

impl Daemon {
    pub(super) fn load(
        home: Home,
        executors: Vec<Arc<dyn AgentExecutor>>,
        log: Arc<Logger>,
    ) -> Result<Self> {
        let root = home.0.join("runs");
        private_run_dir(&root)?;
        let mut runs = BTreeMap::new();
        let ready = Arc::new(Notify::new());
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            let Some(id) = entry
                .file_name()
                .into_string()
                .ok()
                .filter(|id| valid_id(id))
            else {
                continue;
            };
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let path = entry.path();
            private_run_dir(&path)?;
            let text = match fs::read(path.join("run.json")) {
                Ok(text) => text,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
            };
            let mut record: Record = serde_json::from_slice(&text)?;
            if record.outcome.is_none() {
                record.outcome = Some(Outcome::failed(
                    ExecutionError::RunnerLost,
                    "Daemon stopped during execution".into(),
                ));
                record.cleanup = true;
            }
            let run = Run::open(path, record, ready.clone())?;
            run.save()?;
            runs.insert(id, run);
        }
        Ok(Self {
            home,
            labels: Vec::new(),
            log,
            runs,
            executors,
            next_review: 0,
            approvals: Approvals::default(),
            attachments: None,
            ready,
        })
    }
}
