//! Fixed launch profiles and bounded stdio. Agent protocols live in TypeScript.
mod executable;
mod process;
pub mod pty;

pub use executable::external_configured;
pub use process::run;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

#[derive(Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Launch {
    Codex {
        prompt: String,
        resume: Option<String>,
    },
    Pi {},
    External {},
}

pub enum Interactive {
    Pi,
    External,
}

// Only the interactive profiles have a writable pipe.
// The one-shot process receives its input once, then EOF.
pub enum Job {
    Once {
        input: String,
        resume: Option<String>,
    },
    Interactive(Interactive, mpsc::Receiver<String>),
}

impl Launch {
    pub fn prepare(self) -> (Job, Option<mpsc::Sender<String>>) {
        let interactive = |profile| {
            let (tx, rx) = mpsc::channel(8);
            (Job::Interactive(profile, rx), Some(tx))
        };
        match self {
            Self::Codex { prompt, resume } => (
                Job::Once {
                    input: prompt,
                    resume,
                },
                None,
            ),
            Self::Pi {} => interactive(Interactive::Pi),
            Self::External {} => interactive(Interactive::External),
        }
    }
}

/// Private to the desktop process transport. Never log or render these frames.
#[derive(Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Frame {
    Ready { cwd: String },
    Stdout { line: String },
}

/// Only stable failure codes cross IPC. Never serialize OS errors or diagnostics.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AgentError {
    InvalidPrompt,
    FolderUnavailable,
    ProcessUnavailable,
    ProcessStartFailed,
    ProcessTimeout,
    EventTooLarge,
    ProcessFailed,
    Stopped,
}
