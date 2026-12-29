//! Token estimation, thinking-block stripping, stale tool-output clearing,
//! and compaction planning.
//!
//! CJK-aware token estimation, output-token budget reserve, and stale
//! tool-output clearing adapted from Alma (`server-go/internal/compaction/{tokens,toolclear}.go`
//! and `server-go/internal/turns/compact_gate.go`, MIT License, Copyright (c) 2025-2026 yetone,
//! commit 83a9c6d29).

use crate::types::{ContentPart, Message, Role};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CompactionMode {
    Auto,
    Manual,
    Overflow,
}

pub const MAX_CONTEXT_BYTES: usize = 8 * 1024 * 1024;
const MAX_EXCERPT_BYTES: usize = 8 * 1024;
const OUTPUT_TOKEN_RESERVE_MAX: usize = 32_000;
const CHARS_PER_TOKEN_ENGLISH: usize = 4;
const CHARS_PER_TOKEN_CJK: usize = 2;
pub const TOOL_CLEAR_KEEP_RECENT: usize = 3;
pub const TOOL_CLEAR_MIN_BYTES: usize = 600;

fn is_cjk_char(c: char) -> bool {
    matches!(
        c as u32,
        0x4e00..=0x9fff
            | 0x3400..=0x4dbf
            | 0x3040..=0x309f
            | 0x30a0..=0x30ff
            | 0xac00..=0xd7af
    )
}

/// Estimates token count for free text using CJK (~2 chars/token) vs non-CJK
/// (~4 UTF-16 units/token) heuristics.
pub fn estimate_text_tokens(text: &str) -> usize {
    if text.is_empty() {
        return 0;
    }
    let mut cjk = 0usize;
    let mut units = 0usize;
    for c in text.chars() {
        if is_cjk_char(c) {
            cjk += 1;
        }
        units += c.len_utf16();
    }
    cjk.div_ceil(CHARS_PER_TOKEN_CJK) + units.saturating_sub(cjk).div_ceil(CHARS_PER_TOKEN_ENGLISH)
}

/// Computes the usable input token budget after reserving space for model
/// output (`max_tokens`, capped at 32k and at most half the context window).
pub fn effective_input_budget(context_window: usize, max_tokens: Option<u32>) -> usize {
    let reserve = max_tokens
        .map(|m| (m as usize).min(OUTPUT_TOKEN_RESERVE_MAX))
        .unwrap_or(0)
        .min(context_window / 2);
    context_window.saturating_sub(reserve).max(1)
}

/// Clears oversized older tool outputs (`Role::Tool`) while preserving the
/// newest `keep_recent` tool results. Returns the number of tool messages
/// cleared.
pub fn clear_old_tool_outputs(
    messages: &mut [Message],
    keep_recent: usize,
    min_bytes: usize,
) -> usize {
    let tool_indices: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter_map(|(i, m)| (m.role == Role::Tool).then_some(i))
        .collect();
    if tool_indices.len() <= keep_recent {
        return 0;
    }
    let clearable = &tool_indices[..tool_indices.len() - keep_recent];
    let mut cleared = 0usize;
    for &idx in clearable {
        let msg = &mut messages[idx];
        let total_len: usize = msg
            .content
            .iter()
            .map(|p| match p {
                ContentPart::Text { text } => text.len(),
                _ => 0,
            })
            .sum();
        if total_len < min_bytes {
            continue;
        }
        let tool = msg.tool_name.as_deref().unwrap_or("tool");
        msg.content = vec![ContentPart::Text {
            text: format!(
                "[Output of {tool} cleared to save context: {total_len} bytes. Run the tool again if you need its current output.]"
            ),
        }];
        cleared += 1;
    }
    cleared
}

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

    #[test]
    fn estimates_cjk_and_ascii_tokens_and_reserves_output_budget() {
        assert_eq!(estimate_text_tokens(""), 0);
        assert_eq!(estimate_text_tokens("hello world!"), 3);
        assert_eq!(estimate_text_tokens("你好世界"), 2);
        assert_eq!(effective_input_budget(32_768, Some(4_096)), 28_672);
        assert_eq!(effective_input_budget(128_000, Some(64_000)), 96_000);
        assert_eq!(effective_input_budget(4_096, Some(8_192)), 2_048);
    }

    #[test]
    fn clears_only_oversized_older_tool_outputs_preserving_recent_ones() {
        let big = "a".repeat(1200);
        let mut msgs = vec![
            Message::text(Role::System, "sys"),
            Message::tool_result("c1", "read_file", big.clone(), false),
            Message::tool_result("c2", "read_file", "short", false),
            Message::tool_result("c3", "read_file", big.clone(), false),
            Message::tool_result("c4", "read_file", big.clone(), false),
            Message::tool_result("c5", "read_file", big.clone(), false),
        ];
        let cleared =
            clear_old_tool_outputs(&mut msgs, TOOL_CLEAR_KEEP_RECENT, TOOL_CLEAR_MIN_BYTES);
        assert_eq!(cleared, 1);
        assert!(msgs[1].joined_text().contains("cleared to save context"));
        assert_eq!(msgs[2].joined_text(), "short");
        assert_eq!(msgs[3].joined_text(), big);
        assert_eq!(msgs[4].joined_text(), big);
        assert_eq!(msgs[5].joined_text(), big);
    }
}
