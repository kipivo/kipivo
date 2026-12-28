//! Provider error classification and bounded recovery state machine.

use std::sync::LazyLock;

use regex::Regex;

pub const MAX_TRANSIENT_RETRIES: usize = 2;
const TRANSIENT_BACKOFF_MS: [u64; 2] = [200, 500];

const THINKING_REJECTION_FRAGMENTS: &[&str] = &[
    "invalid signature in thinking",
    "invalid thinking signature",
    "thinking block",
    "redacted_thinking",
    "signature in `thinking`",
    "cannot be modified when thinking is enabled",
];

const OVERFLOW_FRAGMENTS: &[&str] = &[
    "context_length_exceeded",
    "context_window_exceeded",
    "model_context_window_exceeded",
    "prompt is too long",
    "prompt_too_long",
    "maximum context length",
];

static NON_RETRYABLE_STATUS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(?:400|401|403|404|413|422)\b").expect("valid regex"));

static TRANSIENT_ERROR_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"\b(?:429|502|503|504|529)\b",
        r"(?i)\brate[_ -]?limit",
        r"(?i)\btoo many requests\b",
        r"(?i)\boverloaded(?:_error)?\b",
        r"(?i)\bservice[_ -]?unavailable\b",
        r"(?i)\bbad[_ -]?gateway\b",
        r"(?i)\bgateway[_ -]?timeout\b",
        r"(?i)\b(?:econnreset|etimedout|econnrefused|socket hang up|fetch failed)\b",
    ]
    .into_iter()
    .map(|pat| Regex::new(pat).expect("valid transient regex"))
    .collect()
});

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RecoveryAttempted {
    pub compact: bool,
    pub strip_thinking: bool,
    pub transient_retries: usize,
    pub fallback_index: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecoveryAction {
    Compact,
    StripThinking,
    RetryTransient { delay_ms: u64 },
    SwitchFallback { next_index: usize },
}

pub struct RecoveryInput<'a> {
    pub stop_reason_is_error: bool,
    pub error_message: &'a str,
    pub has_streamed_output: bool,
    pub fallback_count: usize,
}

fn contains_any(haystack: &str, fragments: &[&str]) -> bool {
    let lower = haystack.to_ascii_lowercase();
    fragments.iter().any(|f| lower.contains(f))
}

pub fn is_thinking_rejection_error(error_message: &str) -> bool {
    !error_message.is_empty() && contains_any(error_message, THINKING_REJECTION_FRAGMENTS)
}

pub fn is_overflow_rejection(error_message: &str) -> bool {
    !error_message.is_empty() && contains_any(error_message, OVERFLOW_FRAGMENTS)
}

pub fn is_transient_provider_error(error_message: &str) -> bool {
    if error_message.is_empty() || NON_RETRYABLE_STATUS_RE.is_match(error_message) {
        return false;
    }
    TRANSIENT_ERROR_PATTERNS
        .iter()
        .any(|pat| pat.is_match(error_message))
}

pub fn classify_recovery(
    attempted: &mut RecoveryAttempted,
    input: RecoveryInput<'_>,
) -> Option<RecoveryAction> {
    if input.has_streamed_output || !input.stop_reason_is_error {
        return None;
    }
    if !attempted.strip_thinking && is_thinking_rejection_error(input.error_message) {
        attempted.strip_thinking = true;
        return Some(RecoveryAction::StripThinking);
    }
    if !attempted.compact && is_overflow_rejection(input.error_message) {
        attempted.compact = true;
        return Some(RecoveryAction::Compact);
    }
    if attempted.transient_retries < MAX_TRANSIENT_RETRIES
        && is_transient_provider_error(input.error_message)
    {
        let delay_ms = TRANSIENT_BACKOFF_MS
            .get(attempted.transient_retries)
            .copied()
            .unwrap_or(*TRANSIENT_BACKOFF_MS.last().unwrap());
        attempted.transient_retries += 1;
        return Some(RecoveryAction::RetryTransient { delay_ms });
    }
    if input.fallback_count > 0
        && attempted.fallback_index < input.fallback_count
        && is_transient_provider_error(input.error_message)
    {
        attempted.fallback_index += 1;
        attempted.transient_retries = MAX_TRANSIENT_RETRIES - 1;
        return Some(RecoveryAction::SwitchFallback {
            next_index: attempted.fallback_index,
        });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_retries_after_streamed_output_or_auth_errors() {
        let mut attempted = RecoveryAttempted::default();
        assert_eq!(
            classify_recovery(
                &mut attempted,
                RecoveryInput {
                    stop_reason_is_error: true,
                    error_message: "429 Too Many Requests",
                    has_streamed_output: true,
                    fallback_count: 1,
                },
            ),
            None
        );
        assert_eq!(
            classify_recovery(
                &mut attempted,
                RecoveryInput {
                    stop_reason_is_error: true,
                    error_message: "401 Unauthorized: rate limit",
                    has_streamed_output: false,
                    fallback_count: 1,
                },
            ),
            None
        );
    }

    #[test]
    fn retries_transient_then_switches_fallback() {
        let mut attempted = RecoveryAttempted::default();
        let req = || RecoveryInput {
            stop_reason_is_error: true,
            error_message: "503 Service Unavailable",
            has_streamed_output: false,
            fallback_count: 1,
        };
        assert_eq!(
            classify_recovery(&mut attempted, req()),
            Some(RecoveryAction::RetryTransient { delay_ms: 200 })
        );
        assert_eq!(
            classify_recovery(&mut attempted, req()),
            Some(RecoveryAction::RetryTransient { delay_ms: 500 })
        );
        assert_eq!(
            classify_recovery(&mut attempted, req()),
            Some(RecoveryAction::SwitchFallback { next_index: 1 })
        );
        assert_eq!(
            classify_recovery(&mut attempted, req()),
            Some(RecoveryAction::RetryTransient { delay_ms: 500 })
        );
        assert_eq!(classify_recovery(&mut attempted, req()), None);
    }

    #[test]
    fn prioritizes_strip_thinking_and_compaction() {
        let mut attempted = RecoveryAttempted::default();
        assert_eq!(
            classify_recovery(
                &mut attempted,
                RecoveryInput {
                    stop_reason_is_error: true,
                    error_message: "invalid thinking signature",
                    has_streamed_output: false,
                    fallback_count: 0,
                },
            ),
            Some(RecoveryAction::StripThinking)
        );
        assert_eq!(
            classify_recovery(
                &mut attempted,
                RecoveryInput {
                    stop_reason_is_error: true,
                    error_message: "context_length_exceeded",
                    has_streamed_output: false,
                    fallback_count: 0,
                },
            ),
            Some(RecoveryAction::Compact)
        );
    }
}
