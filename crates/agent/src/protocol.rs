use serde::Serialize;
use serde_json::Value;

pub const FAILED: &str =
    "Codex could not finish the turn. Check your connection and run codex login in a terminal.";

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
    pub fn parse(&mut self, line: &[u8]) -> Result<Option<Event>, &'static str> {
        let event: Value = serde_json::from_slice(line).map_err(|_| FAILED)?;
        match event["type"].as_str().unwrap_or_default() {
            "thread.started" => {
                let id = event["thread_id"].as_str().ok_or(FAILED)?;
                if !(1..=64).contains(&id.len())
                    || id.starts_with('-')
                    || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
                {
                    return Err(FAILED);
                }
                self.thread = Some(ThreadId(id.to_owned()));
            }
            "item.started" if event["item"]["type"] == "command_execution" => {
                return Ok(Some(Event::Working));
            }
            "item.completed" if event["item"]["type"] == "agent_message" => {
                let text = event["item"]["text"].as_str().ok_or(FAILED)?.trim();
                if !text.is_empty() {
                    self.answered = true;
                    return Ok(Some(Event::Message {
                        text: text.to_owned(),
                    }));
                }
            }
            "turn.completed" => self.completed = true,
            "turn.failed" => return Err(FAILED),
            _ => {}
        }
        Ok(None)
    }

    pub fn finish(self) -> Result<ThreadId, &'static str> {
        self.thread
            .filter(|_| self.answered && self.completed)
            .ok_or(FAILED)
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
        assert!(
            turn.parse(br#"{"type":"thread.started","thread_id":"--last"}"#)
                .is_err()
        );
        assert!(
            turn.parse(br#"{"type":"turn.failed","error":{"message":"private"}}"#)
                .is_err()
        );
        assert!(turn.parse(b"not json").is_err());
        assert!(turn.finish().is_err());
    }
}
