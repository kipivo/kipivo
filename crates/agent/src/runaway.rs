//! Runaway tool-call argument detector.
//!
//! Stops a provider stream if a tool call's arguments degenerate into a short
//! repeating unit (period 1..=256) across a 16 KiB character window, preventing
//! runaway token generation.
//!
//! Adapted from Alma (`server-go/internal/turns/runaway.go`, MIT License,
//! Copyright (c) 2025-2026 yetone, commit 83a9c6d29).

/// Sliding window size (in Unicode scalar values) checked for periodicity.
pub const RUNAWAY_WINDOW: usize = 16 * 1024;

/// Maximum period length (in Unicode scalar values) checked.
pub const RUNAWAY_MAX_PERIOD: usize = 256;

const RUNAWAY_CHECK_EVERY: usize = 1024;

/// Returns the shortest repeating unit if the last `RUNAWAY_WINDOW` characters
/// of `chars` are strictly periodic with period `1..=RUNAWAY_MAX_PERIOD`.
pub fn repeating_unit(chars: &[char]) -> Option<String> {
    if chars.len() < RUNAWAY_WINDOW {
        return None;
    }
    let slice = &chars[chars.len() - RUNAWAY_WINDOW..];
    'period: for p in 1..=RUNAWAY_MAX_PERIOD {
        for i in p..slice.len() {
            if slice[i] != slice[i - p] {
                continue 'period;
            }
        }
        return Some(slice[slice.len() - p..].iter().collect());
    }
    None
}

/// Rotates `unit` so it starts right after whitespace or punctuation when
/// possible (e.g. `"e tim"` -> `"time "`).
pub fn readable_unit(unit: &str) -> String {
    let chars: Vec<char> = unit.chars().collect();
    if chars.is_empty() {
        return String::new();
    }
    let is_punct = |c: char| {
        c.is_whitespace()
            || matches!(
                c,
                '.' | ','
                    | ';'
                    | ':'
                    | '!'
                    | '?'
                    | '('
                    | ')'
                    | '['
                    | ']'
                    | '{'
                    | '}'
                    | '"'
                    | '\''
                    | '`'
            )
    };
    let checks: [&dyn Fn(char) -> bool; 2] = [&char::is_whitespace, &is_punct];
    for is_break in checks {
        for k in 0..chars.len() {
            let first = chars[k];
            let last = chars[(k + chars.len() - 1) % chars.len()];
            if !is_break(first) && is_break(last) {
                let mut turned = String::with_capacity(unit.len());
                turned.extend(&chars[k..]);
                turned.extend(&chars[..k]);
                return turned;
            }
        }
    }
    unit.to_string()
}

/// Incremental per-tool-call runaway detector.
#[derive(Default)]
pub struct RunawayDetector {
    buf: Vec<char>,
    unchecked: usize,
}

impl RunawayDetector {
    /// Feeds a chunk of streamed tool arguments. Returns the readable repeating
    /// unit once a runaway loop is detected.
    pub fn push(&mut self, delta: &str) -> Option<String> {
        let added_start = self.buf.len();
        self.buf.extend(delta.chars());
        let added = self.buf.len() - added_start;
        if self.buf.len() > 2 * RUNAWAY_WINDOW {
            let drain = self.buf.len() - RUNAWAY_WINDOW;
            self.buf.drain(..drain);
        }
        self.unchecked += added;
        if self.unchecked >= RUNAWAY_CHECK_EVERY {
            self.unchecked = 0;
            if let Some(unit) = repeating_unit(&self.buf) {
                return Some(readable_unit(&unit));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_repeating_unit_across_runaway_window() {
        let mut det = RunawayDetector::default();
        let chunk = "time.sleep(1)\n";
        let mut detected = None;
        for _ in 0..2000 {
            if let Some(unit) = det.push(chunk) {
                detected = Some(unit);
                break;
            }
        }
        assert_eq!(detected.as_deref(), Some("time.sleep(1)\n"));
    }

    #[test]
    fn ignores_non_repeating_large_tool_arguments() {
        let mut det = RunawayDetector::default();
        for i in 0..2500 {
            let chunk = format!("line-{i:04}: unique payload value {i}\n");
            assert!(det.push(&chunk).is_none());
        }
    }

    #[test]
    fn rotates_unit_to_readable_boundary() {
        assert_eq!(readable_unit("e tim"), "time ");
        assert_eq!(readable_unit("abc"), "abc");
    }
}
