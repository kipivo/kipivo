//! Token estimation, thinking-block stripping, and compaction planning.

use crate::types::{ContentPart, Message, Role};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CompactionMode {
    Auto,
    Manual,
    Overflow,
}

pub const MAX_CONTEXT_BYTES: usize = 8 * 1024 * 1024;
const MAX_EXCERPT_BYTES: usize = 8 * 1024;

// Count the encoded bytes without allocating a second copy of the transcript.
pub fn context_bytes(messages: &[Message]) -> usize {
    #[derive(Default)]
    struct Counter(usize);
    impl std::io::Write for Counter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0 = self.0.saturating_add(buf.len());
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut count = Counter::default();
    if serde_json::to_writer(&mut count, messages).is_err() {
        return usize::MAX;
    }
    count.0
}

pub fn estimate_tokens(messages: &[Message]) -> usize {
    if messages.is_empty() {
        return 0;
    }
    (context_bytes(messages) as f64 / 2.5).ceil() as usize
}

pub fn used_tokens(messages: &[Message]) -> usize {
    if let Some((idx, reply)) = messages
        .iter()
        .enumerate()
        .rev()
        .find(|(_, m)| m.role == Role::Assistant)
        && reply.usage.total_tokens > 0
    {
        return usize::try_from(reply.usage.total_tokens)
            .unwrap_or(usize::MAX)
            .saturating_add(estimate_tokens(&messages[idx + 1..]));
    }
    estimate_tokens(messages)
}

pub fn strip_thinking_blocks(messages: &mut [Message]) -> bool {
    let mut changed = false;
    for msg in messages.iter_mut() {
        if msg.role != Role::Assistant {
            continue;
        }
        let before = msg.content.len();
        msg.content
            .retain(|part| !matches!(part, ContentPart::Thinking { .. }));
        if msg.content.len() != before {
            changed = true;
        }
    }
    changed
}

pub struct CompactionPlan {
    pub system: Message,
    pub transcript: String,
    pub tail: Vec<Message>,
}

pub fn plan_compaction(
    messages: &[Message],
    budget: usize,
    mode: CompactionMode,
) -> Option<CompactionPlan> {
    if mode == CompactionMode::Auto && used_tokens(messages) < (budget as f64 * 0.85) as usize {
        return None;
    }
    let system = messages.first().filter(|m| m.role == Role::System)?.clone();
    let current = match mode {
        CompactionMode::Manual => messages.len(),
        CompactionMode::Auto | CompactionMode::Overflow => {
            messages.iter().rposition(|m| m.role == Role::User)?
        }
    };
    if current < 1 {
        return None;
    }
    let recent_budget = 1024usize.max((budget as f64 * 0.45) as usize);
    let mut cut = current;
    let mut size = estimate_tokens(&messages[current..]);
    if mode != CompactionMode::Manual {
        if size > recent_budget {
            // Retain the current question and the last assistant tool batch
            // together with all its results. Never orphan a tool response.
            if let Some(call) = messages.iter().rposition(|m| m.role == Role::Assistant)
                && call > current + 1
            {
                cut = call;
            }
        } else {
            for i in (2..current).rev() {
                size = size.saturating_add(estimate_tokens(&messages[i..=i]));
                if size > recent_budget {
                    break;
                }
                if messages[i].role == Role::User {
                    cut = i;
                }
            }
        }
    }
    if cut <= 1 {
        return None;
    }
    let mut tail = Vec::new();
    if cut > current {
        tail.push(messages[current].clone());
    }
    tail.extend_from_slice(&messages[cut..]);

    // Keep a bounded excerpt of recent visible conversation. A JSON dump here
    // would retain raw tool outputs and reasoning, then allocate it again when
    // truncating. Repeated user questions are distinct messages.
    let mut excerpts = Vec::new();
    let mut remaining = MAX_EXCERPT_BYTES;
    for (i, message) in messages[..cut].iter().enumerate().rev() {
        if i == current {
            continue;
        }
        let label = match message.role {
            Role::User => "User: ",
            Role::Assistant => "Assistant: ",
            _ => continue,
        };
        if remaining <= label.len() + 1 {
            break;
        }
        let mut line = String::from(label);
        for part in &message.content {
            if let ContentPart::Text { text } = part {
                let end = text.floor_char_boundary(remaining - line.len() - 1);
                line.push_str(&text[..end]);
                if end < text.len() {
                    break;
                }
            }
        }
        if line.len() > label.len() {
            remaining -= line.len() + 1;
            excerpts.push(line);
        }
    }
    excerpts.reverse();
    Some(CompactionPlan {
        system,
        transcript: excerpts.join("\n"),
        tail,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_thinking_blocks_from_assistant_messages_only() {
        let mut msgs = vec![
            Message::text(Role::System, "sys"),
            Message {
                role: Role::Assistant,
                content: vec![
                    ContentPart::Thinking {
                        thinking: "hmm".into(),
                        signature: Some("sig".into()),
                    },
                    ContentPart::Text {
                        text: "answer".into(),
                    },
                ],
                tool_call_id: None,
                tool_name: None,
                is_error: false,
                usage: Default::default(),
            },
        ];
        assert!(strip_thinking_blocks(&mut msgs));
        assert_eq!(msgs[1].content.len(), 1);
        assert!(!strip_thinking_blocks(&mut msgs));
    }

    #[test]
    fn plans_compaction_preserving_system_and_latest_user_turn() {
        let msgs = vec![
            Message::text(Role::System, "sys"),
            Message::text(Role::User, "old question"),
            Message::text(Role::Assistant, "old answer"),
            Message::text(Role::User, "new question"),
        ];
        let plan = plan_compaction(&msgs, 50, CompactionMode::Overflow).expect("plan");
        assert_eq!(plan.system.role, Role::System);
        assert!(plan.transcript.contains("old question"));
        assert_eq!(plan.tail.last().unwrap().joined_text(), "new question");
    }

    #[test]
    fn bounds_the_excerpt_and_keeps_a_complete_tool_exchange() {
        let mut answer = Message::text(Role::Assistant, "中".repeat(12_000));
        answer.content.push(ContentPart::Thinking {
            thinking: "private".into(),
            signature: None,
        });
        let msgs = vec![
            Message::text(Role::System, "sys"),
            Message::text(Role::User, "go"),
            answer,
            Message::text(Role::User, "go"),
            Message::text(Role::Assistant, "planning"),
            Message::tool_result("a", "files", "raw-file".repeat(4000), false),
            Message::text(Role::Assistant, "last tool batch"),
            Message::tool_result("b", "files", "one", false),
            Message::tool_result("c", "search", "two", false),
        ];
        assert_eq!(
            context_bytes(&msgs),
            serde_json::to_vec(&msgs).unwrap().len()
        );
        let plan = plan_compaction(&msgs, 4096, CompactionMode::Auto).unwrap();
        assert!(plan.transcript.len() <= MAX_EXCERPT_BYTES);
        assert!(plan.transcript.contains("planning"));
        assert!(!plan.transcript.contains("raw-file") && !plan.transcript.contains("private"));
        assert_eq!(plan.tail[0], msgs[3]);
        assert_eq!(plan.tail[1..], msgs[6..]);
    }

    #[test]
    fn repeated_user_text_does_not_discard_distinct_turns() {
        let msgs = vec![
            Message::text(Role::System, "sys"),
            Message::text(Role::User, "go"),
            Message::text(Role::Assistant, "first"),
            Message::text(Role::User, "go"),
        ];
        assert!(plan_compaction(&msgs, 4096, CompactionMode::Auto).is_none());
        let plan = plan_compaction(&msgs, 4096, CompactionMode::Overflow).unwrap();
        assert!(plan.transcript.contains("User: go"));
        assert_eq!(plan.tail, msgs[3..]);
    }
}
