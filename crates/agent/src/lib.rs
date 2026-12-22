//! Fixed launch profiles and bounded stdio. Agent protocols live in TypeScript.
mod executable;
mod process;
pub mod pty;

pub use executable::external_configured;
pub use process::{model_catalog, profile_settings, run, start_service, stop_orphan};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ChatAccess {
    #[default]
    ReadOnly,
    WorkspaceWrite,
    FullAccess,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum CatalogSource {
    Codex,
    Pi,
    PiList,
}

pub const MAX_PROMPT_CHARS: usize = 16_000;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum ReasoningEffort {
    None,
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
    Ultra,
    Persistent,
}

impl ReasoningEffort {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
            Self::Ultra => "ultra",
            Self::Persistent => "persistent",
        }
    }

    pub fn is_valid_name(value: &str) -> bool {
        matches!(
            value,
            "none"
                | "minimal"
                | "low"
                | "medium"
                | "high"
                | "xhigh"
                | "max"
                | "ultra"
                | "persistent"
        )
    }
}

#[derive(Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(deny_unknown_fields)]
pub struct ModelSettings {
    pub id: String,
    pub effort: Option<ReasoningEffort>,
    pub fast: bool,
}

#[derive(Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Launch {
    Codex {
        prompt: String,
        resume: Option<String>,
        access: ChatAccess,
        model: Option<ModelSettings>,
    },
    Kipivo {
        access: ChatAccess,
    },
    Pi {
        access: ChatAccess,
    },
    External {},
}

pub enum Interactive {
    Kipivo(ChatAccess),
    Pi(ChatAccess),
    External,
}

// Only the interactive profiles have a writable pipe.
// The one-shot process receives its input once, then EOF.
pub enum Job {
    Once {
        input: String,
        resume: Option<String>,
        access: ChatAccess,
        model: Option<ModelSettings>,
    },
    Interactive(Interactive, mpsc::Receiver<String>),
}

impl Job {
    pub fn chat_access(&self) -> Option<ChatAccess> {
        match self {
            Self::Once { access, .. }
            | Self::Interactive(Interactive::Pi(access) | Interactive::Kipivo(access), _) => {
                Some(*access)
            }
            Self::Interactive(Interactive::External, _) => None,
        }
    }
}

impl Launch {
    pub fn prepare(self) -> (Job, Option<mpsc::Sender<String>>) {
        let interactive = |profile| {
            let (tx, rx) = mpsc::channel(8);
            (Job::Interactive(profile, rx), Some(tx))
        };
        match self {
            Self::Codex {
                prompt,
                resume,
                access,
                model,
            } => (
                Job::Once {
                    input: prompt,
                    resume,
                    access,
                    model,
                },
                None,
            ),
            Self::Kipivo { access } => interactive(Interactive::Kipivo(access)),
            Self::Pi { access } => interactive(Interactive::Pi(access)),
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
