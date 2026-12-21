use serde::Serialize;

/// Public IPC codes only. Never include prompts, thread IDs or subprocess errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AgentError {
    InvalidPrompt,
    FolderUnavailable,
    CodexUnavailable,
    CodexStartFailed,
    CodexTimeout,
    CodexEventTooLarge,
    CodexFailed,
    Stopped,
}

#[derive(Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Working,
    Message { text: String },
}
