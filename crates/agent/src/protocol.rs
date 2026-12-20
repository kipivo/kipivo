use serde::Serialize;
use serde_json::Value;

/// Public IPC codes only. Never include prompts, thread IDs or subprocess errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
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

#[derive(Clone, Debug, PartialEq)]
pub struct ThreadId(pub(crate) String);

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Working,
    Message { text: String },
}

#[derive(Default)]
pub(crate) struct Turn {
    thread: Option<ThreadId>,
    answered: bool,
    completed: bool,
}

impl Turn {
    // Keep tool arguments, command output, internal reasoning and raw errors out of the webview.
    pub fn parse(&mut self, line: &[u8]) -> Result<Option<Event>, AgentError> {
        let event: Value = serde_json::from_slice(line).map_err(|_| AgentError::CodexFailed)?;
        match event["type"].as_str().unwrap_or_default() {
            "thread.started" => {
                let id = event["thread_id"].as_str().ok_or(AgentError::CodexFailed)?;
                if !(1..=64).contains(&id.len())
                    || id.starts_with('-')
                    || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
                {
                    return Err(AgentError::CodexFailed);
                }
                self.thread = Some(ThreadId(id.to_owned()));
            }
            "item.started" if event["item"]["type"] == "command_execution" => {
                return Ok(Some(Event::Working));
            }
            "item.completed" if event["item"]["type"] == "agent_message" => {
                let text = event["item"]["text"]
                    .as_str()
                    .ok_or(AgentError::CodexFailed)?
                    .trim();
                if !text.is_empty() {
                    self.answered = true;
                    return Ok(Some(Event::Message {
                        text: text.to_owned(),
                    }));
                }
            }
            "turn.completed" => self.completed = true,
            "turn.failed" => return Err(AgentError::CodexFailed),
            _ => {}
        }
        Ok(None)
    }

    pub fn finish(self) -> Result<ThreadId, AgentError> {
        self.thread
            .filter(|_| self.answered && self.completed)
            .ok_or(AgentError::CodexFailed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_completed_public_messages_reach_the_ui() {
        let mut turn = Turn::default();
        turn.parse(br#"{"type":"thread.started","thread_id":"123-ab"}"#)
            .unwrap();
        for item in [
            "command_execution",
            "reasoning",
            "file_change",
            "mcp_tool_call",
        ] {
            let private =
                serde_json::json!({"type":"item.completed","item":{"type":item,"text":"private"}});
            assert_eq!(turn.parse(private.to_string().as_bytes()), Ok(None));
        }
        assert_eq!(
            turn.parse(
                br#"{"type":"item.completed","item":{"type":"agent_message","text":"Hello"}}"#
            ),
            Ok(Some(Event::Message {
                text: "Hello".into()
            }))
        );
        turn.parse(br#"{"type":"turn.completed"}"#).unwrap();
        assert_eq!(turn.finish(), Ok(ThreadId("123-ab".into())));
    }

    #[test]
    fn incomplete_or_unsafe_sessions_are_rejected() {
        let mut turn = Turn::default();
        for line in [
            br#"{"type":"thread.started","thread_id":"--last"}"#.as_slice(),
            br#"{"type":"turn.failed","error":{"message":"private"}}"#,
            b"not json",
        ] {
            assert_eq!(turn.parse(line), Err(AgentError::CodexFailed));
        }
        assert_eq!(turn.finish(), Err(AgentError::CodexFailed));
    }

    #[test]
    fn ipc_errors_are_stable_strings() {
        for (error, code) in [
            (AgentError::InvalidPrompt, "INVALID_PROMPT"),
            (AgentError::FolderUnavailable, "FOLDER_UNAVAILABLE"),
            (AgentError::CodexUnavailable, "CODEX_UNAVAILABLE"),
            (AgentError::CodexStartFailed, "CODEX_START_FAILED"),
            (AgentError::CodexTimeout, "CODEX_TIMEOUT"),
            (AgentError::CodexEventTooLarge, "CODEX_EVENT_TOO_LARGE"),
            (AgentError::CodexFailed, "CODEX_FAILED"),
            (AgentError::Stopped, "STOPPED"),
        ] {
            assert_eq!(serde_json::to_value(error).unwrap(), code);
        }
    }
}
