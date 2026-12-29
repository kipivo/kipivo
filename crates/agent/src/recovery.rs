//! Provider error classification and bounded recovery state machine.
//!
//! Retry-After and quota-exhaustion classification adapted from Alma
//! (`server-go/ai/retry.go`, MIT License, Copyright (c) 2025-2026 yetone, commit 83a9c6d29).

use std::sync::LazyLock;

use regex::Regex;

pub const MAX_TRANSIENT_RETRIES: usize = 2;
const TRANSIENT_BACKOFF_MS: [u64; 2] = [200, 500];
const MAX_RETRY_AFTER_MS: u64 = 60_000;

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

static QUOTA_EXHAUSTED_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)usage limit|usage_limit|insufficient_quota|exceeded your current quota|quota (?:has been )?exceeded|quota exhausted|out of credits|credit balance is too low|insufficient (?:balance|credits?)|billing hard limit|余额不足|额度已用完|用量已达上限",
    )
    .expect("valid quota regex")
});

static CANNOT_PASS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:econnrefused|connection refused)\b").expect("valid cannot-pass regex")
});

static TRANSIENT_ERROR_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"\b(?:429|502|503|504|529)\b",
        r"(?i)\brate[_ -]?limit",
        r"(?i)\btoo many requests\b",
        r"(?i)\boverloaded(?:_error)?\b",
        r"(?i)\bservice[_ -]?unavailable\b",
        r"(?i)\bbad[_ -]?gateway\b",
        r"(?i)\bgateway[_ -]?timeout\b",
        r"(?i)\b(?:econnreset|etimedout|socket hang up|fetch failed)\b",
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
    pub retry_after_ms: Option<u64>,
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

pub fn is_quota_exhausted(error_message: &str) -> bool {
    !error_message.is_empty() && QUOTA_EXHAUSTED_RE.is_match(error_message)
}

pub fn is_cannot_pass_error(error_message: &str) -> bool {
    !error_message.is_empty()
        && (is_quota_exhausted(error_message) || CANNOT_PASS_RE.is_match(error_message))
}

pub fn is_transient_provider_error(error_message: &str) -> bool {
    if error_message.is_empty()
        || NON_RETRYABLE_STATUS_RE.is_match(error_message)
        || is_cannot_pass_error(error_message)
    {
        return false;
    }
    TRANSIENT_ERROR_PATTERNS
        .iter()
        .any(|pat| pat.is_match(error_message))
}

fn effective_retry_delay_ms(backoff_ms: u64, retry_after_ms: Option<u64>) -> u64 {
    match retry_after_ms {
        Some(ms) if ms < MAX_RETRY_AFTER_MS || ms < backoff_ms => ms,
        _ => backoff_ms,
    }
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
    let transient = is_transient_provider_error(input.error_message);
    if attempted.transient_retries < MAX_TRANSIENT_RETRIES && transient {
        let backoff_ms = TRANSIENT_BACKOFF_MS
            .get(attempted.transient_retries)
            .copied()
            .unwrap_or(*TRANSIENT_BACKOFF_MS.last().unwrap());
        let delay_ms = effective_retry_delay_ms(backoff_ms, input.retry_after_ms);
        attempted.transient_retries += 1;
        return Some(RecoveryAction::RetryTransient { delay_ms });
    }
    if input.fallback_count > 0
        && attempted.fallback_index < input.fallback_count
        && (transient || is_cannot_pass_error(input.error_message))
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
                    retry_after_ms: None,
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
                    retry_after_ms: None,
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
            retry_after_ms: None,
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
    fn honors_retry_after_when_bounded() {
        let mut attempted = RecoveryAttempted::default();
        assert_eq!(
            classify_recovery(
                &mut attempted,
                RecoveryInput {
                    stop_reason_is_error: true,
                    error_message: "HTTP 429: service unavailable",
                    has_streamed_output: false,
                    fallback_count: 0,
                    retry_after_ms: Some(1500),
                },
            ),
            Some(RecoveryAction::RetryTransient { delay_ms: 1500 })
        );
        // Server asking for 120s is ignored in favor of bounded backoff.
        assert_eq!(
            classify_recovery(
                &mut attempted,
                RecoveryInput {
                    stop_reason_is_error: true,
                    error_message: "HTTP 429: service unavailable",
                    has_streamed_output: false,
                    fallback_count: 0,
                    retry_after_ms: Some(120_000),
                },
            ),
            Some(RecoveryAction::RetryTransient { delay_ms: 500 })
        );
    }

    #[test]
    fn does_not_retry_quota_exhaustion_or_connection_refused_on_same_provider() {
        let mut attempted = RecoveryAttempted::default();
        assert_eq!(
            classify_recovery(
                &mut attempted,
                RecoveryInput {
                    stop_reason_is_error: true,
                    error_message: "HTTP 429: quota exhausted",
                    has_streamed_output: false,
                    fallback_count: 0,
                    retry_after_ms: Some(1000),
                },
            ),
            None
        );
        assert_eq!(
            classify_recovery(
                &mut attempted,
                RecoveryInput {
                    stop_reason_is_error: true,
                    error_message: "fetch failed: connection refused",
                    has_streamed_output: false,
                    fallback_count: 0,
                    retry_after_ms: None,
                },
            ),
            None
        );
        // With a fallback configured, quota exhaustion switches directly without burning retries.
        assert_eq!(
            classify_recovery(
                &mut attempted,
                RecoveryInput {
                    stop_reason_is_error: true,
                    error_message: "HTTP 429: quota exhausted",
                    has_streamed_output: false,
                    fallback_count: 1,
                    retry_after_ms: None,
                },
            ),
            Some(RecoveryAction::SwitchFallback { next_index: 1 })
        );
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
                    retry_after_ms: None,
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
                    retry_after_ms: None,
                },
            ),
            Some(RecoveryAction::Compact)
        );
    }
}
