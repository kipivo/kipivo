//! Guard against models getting stuck repeating the exact same tool call with
//! the exact same result without making progress.
//!
//! Adapted from Alma (`server-go/internal/turns/repeatcall.go`, MIT License,
//! Copyright (c) 2025-2026 yetone, commit 83a9c6d29).

use serde_json::Value;

/// Warn the model after this many identical consecutive tool calls with the
/// same output so it can change strategy before the turn is stopped.
pub const REPEAT_WARN_THRESHOLD: usize = 3;

/// Stop the turn once the same tool call and result repeat this many times in
/// a row without any change in output.
pub const REPEAT_STOP_THRESHOLD: usize = 5;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RepeatVerdict {
    Continue,
    Warn,
    Stop { tool: String },
}

#[derive(Default)]
pub struct RepeatGuard {
    last_key: Option<String>,
    streak: usize,
}

impl RepeatGuard {
    pub fn record(
        &mut self,
        tool: &str,
        arguments: &Value,
        is_error: bool,
        output: &str,
    ) -> RepeatVerdict {
        let key = repeat_call_key(tool, arguments, is_error, output);
        if self.last_key.as_deref() == Some(key.as_str()) {
            self.streak += 1;
        } else {
            self.last_key = Some(key);
            self.streak = 1;
        }
        if self.streak >= REPEAT_STOP_THRESHOLD {
            RepeatVerdict::Stop {
                tool: tool.to_string(),
            }
        } else if self.streak >= REPEAT_WARN_THRESHOLD {
            RepeatVerdict::Warn
        } else {
            RepeatVerdict::Continue
        }
    }
}

fn normalize_output(output: &str) -> String {
    if let Ok(Value::Object(mut map)) = serde_json::from_str::<Value>(output) {
        map.retain(|k, _| {
            !(k.ends_with("Ms") || k.ends_with("At") || k.ends_with("_ms") || k.ends_with("_at"))
        });
        if let Ok(serialized) = serde_json::to_string(&Value::Object(map)) {
            return serialized;
        }
    }
    output.to_string()
}

fn repeat_call_key(tool: &str, arguments: &Value, is_error: bool, output: &str) -> String {
    let args = serde_json::to_string(arguments).unwrap_or_default();
    let norm_out = if is_error {
        output.to_string()
    } else {
        normalize_output(output)
    };
    format!("{tool}\0{args}\0{is_error}\0{norm_out}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn warns_then_stops_on_identical_repeated_calls() {
        let mut guard = RepeatGuard::default();
        let args = json!({"path": "README.md"});
        assert_eq!(
            guard.record("read_file", &args, false, "same"),
            RepeatVerdict::Continue
        );
        assert_eq!(
            guard.record("read_file", &args, false, "same"),
            RepeatVerdict::Continue
        );
        assert_eq!(
            guard.record("read_file", &args, false, "same"),
            RepeatVerdict::Warn
        );
        assert_eq!(
            guard.record("read_file", &args, false, "same"),
            RepeatVerdict::Warn
        );
        assert_eq!(
            guard.record("read_file", &args, false, "same"),
            RepeatVerdict::Stop {
                tool: "read_file".into()
            }
        );
    }

    #[test]
    fn resets_streak_when_output_or_arguments_change() {
        let mut guard = RepeatGuard::default();
        let args = json!({"path": "status.txt"});
        for _ in 0..2 {
            assert_eq!(
                guard.record("read_file", &args, false, "pending"),
                RepeatVerdict::Continue
            );
        }
        // Output changes (polling progress) -> resets streak.
        assert_eq!(
            guard.record("read_file", &args, false, "running"),
            RepeatVerdict::Continue
        );
        assert_eq!(
            guard.record("read_file", &args, false, "running"),
            RepeatVerdict::Continue
        );
        // Arguments change -> resets streak.
        assert_eq!(
            guard.record("read_file", &json!({"path": "other.txt"}), false, "running"),
            RepeatVerdict::Continue
        );
    }

    #[test]
    fn strips_volatile_timing_fields_from_json_outputs() {
        let mut guard = RepeatGuard::default();
        let args = json!({"query": "foo"});
        for i in 0..REPEAT_STOP_THRESHOLD {
            let out = format!(
                r#"{{"ok":true,"durationMs":{},"finishedAt":"2026-01-01T00:00:0{i}Z"}}"#,
                i * 10
            );
            let verdict = guard.record("search", &args, false, &out);
            if i + 1 == REPEAT_STOP_THRESHOLD {
                assert_eq!(
                    verdict,
                    RepeatVerdict::Stop {
                        tool: "search".into()
                    }
                );
            }
        }
    }
}
