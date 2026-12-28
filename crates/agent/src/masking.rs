//! Session-scoped outbound secret masking and streaming placeholder restoration.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::Value;

pub const SECRET_PLACEHOLDER_PREFIX: &str = "__KIPIVO_SECRET_";
const SECRET_PLACEHOLDER_SUFFIX: &str = "__";
const MAX_VAULT_ENTRIES: usize = 4096;
const MAX_PARTIAL_PREFIX_LEN: usize = SECRET_PLACEHOLDER_PREFIX.len() + 8 + 1;

static PLACEHOLDER_EXACT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^__KIPIVO_SECRET_\d+__$").expect("valid regex"));
static PLACEHOLDER_GLOBAL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"__KIPIVO_SECRET_(\d+)__").expect("valid regex"));
static PARTIAL_TAIL_DIGITS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^__KIPIVO_SECRET_\d{1,8}_?$").expect("valid regex"));
static PEM_PRIVATE_KEY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?s)-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----.{16,}?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----",
    )
    .expect("valid regex")
});
static URL_CREDENTIALS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b([a-z][a-z0-9+.-]*://[^/\s:@]{1,128}:)([^/\s@]{6,256})(@[A-Za-z0-9\[\].:-]+)",
    )
    .expect("valid regex")
});
static TOKEN_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"\bsk-ant-[A-Za-z0-9_-]{24,256}\b",
        r"\bsk-(?:proj-|svcacct-|admin-)[A-Za-z0-9_-]{24,256}\b",
        r"\bsk-[A-Za-z0-9]{32,128}\b",
        r"\bAIza[0-9A-Za-z_-]{35}\b",
        r"\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})\b",
        r"\b(?:glpat-[A-Za-z0-9_-]{20,128}|xox[baprs]-[A-Za-z0-9-]{20,255}|npm_[A-Za-z0-9]{36,128}|hf_[A-Za-z0-9]{34,128}|(?:sk|rk)_live_[A-Za-z0-9]{24,128})\b",
        r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
        r"\beyJ[A-Za-z0-9_-]{10,512}\.eyJ[A-Za-z0-9_-]{10,2048}\.[A-Za-z0-9_-]{16,512}\b",
    ]
    .into_iter()
    .map(|pat| Regex::new(pat).expect("valid token regex"))
    .collect()
});

#[derive(Default)]
pub struct SecretVault {
    by_secret: HashMap<String, String>,
    by_token: HashMap<String, String>,
    next_id: usize,
}

impl SecretVault {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.by_token.len()
    }

    pub fn is_empty(&self) -> bool {
        self.by_token.is_empty()
    }

    fn placeholder_for(&mut self, secret: &str) -> String {
        if secret.is_empty() || PLACEHOLDER_EXACT_RE.is_match(secret) {
            return secret.to_string();
        }
        if let Some(existing) = self.by_secret.get(secret) {
            return existing.clone();
        }
        if self.by_token.len() >= MAX_VAULT_ENTRIES {
            return format!("{SECRET_PLACEHOLDER_PREFIX}OVERFLOW__");
        }
        self.next_id += 1;
        let token = format!(
            "{SECRET_PLACEHOLDER_PREFIX}{}{SECRET_PLACEHOLDER_SUFFIX}",
            self.next_id
        );
        self.by_secret.insert(secret.to_string(), token.clone());
        self.by_token.insert(token.clone(), secret.to_string());
        token
    }

    pub fn mask_text(&mut self, input: &str) -> String {
        if input.is_empty() {
            return String::new();
        }
        let mut current = PEM_PRIVATE_KEY_RE
            .replace_all(input, |caps: &Captures<'_>| self.placeholder_for(&caps[0]))
            .into_owned();
        if let Cow::Owned(replaced) =
            URL_CREDENTIALS_RE.replace_all(&current, |caps: &Captures<'_>| {
                let password = &caps[2];
                if PLACEHOLDER_EXACT_RE.is_match(password) {
                    caps[0].to_string()
                } else {
                    format!("{}{}{}", &caps[1], self.placeholder_for(password), &caps[3])
                }
            })
        {
            current = replaced;
        }
        for pattern in TOKEN_PATTERNS.iter() {
            if let Cow::Owned(replaced) = pattern.replace_all(&current, |caps: &Captures<'_>| {
                self.placeholder_for(&caps[0])
            }) {
                current = replaced;
            }
        }
        current
    }

    // Charge expansion before appending. A small placeholder may represent a
    // much larger value, and a provider can repeat it many times in one event.
    fn restore(&self, input: &str, extra: &mut usize) -> Result<(String, usize), &'static str> {
        if self.by_token.is_empty() || !input.contains(SECRET_PLACEHOLDER_PREFIX) {
            return Ok((input.to_string(), 0));
        }
        let mut out = String::with_capacity(input.len());
        let mut cursor = 0;
        let mut last_replaced_end = 0;
        for m in PLACEHOLDER_GLOBAL_RE.find_iter(input) {
            let token = m.as_str();
            let Some(secret) = self.by_token.get(token) else {
                continue;
            };
            *extra = extra
                .checked_sub(secret.len().saturating_sub(token.len()))
                .ok_or("restored provider output exceeds size limit")?;
            out.push_str(&input[cursor..m.start()]);
            out.push_str(secret);
            cursor = m.end();
            last_replaced_end = out.len();
        }
        out.push_str(&input[cursor..]);
        Ok((out, last_replaced_end))
    }

    pub fn mask_json(&mut self, value: &Value) -> Value {
        match value {
            Value::String(s) => Value::String(self.mask_text(s)),
            Value::Array(items) => Value::Array(items.iter().map(|v| self.mask_json(v)).collect()),
            Value::Object(map) => Value::Object(
                map.iter()
                    .map(|(k, v)| (k.clone(), self.mask_json(v)))
                    .collect(),
            ),
            other => other.clone(),
        }
    }

    pub fn unmask_json(&self, value: &mut Value, extra: &mut usize) -> Result<(), &'static str> {
        match value {
            Value::String(s) if s.contains(SECRET_PLACEHOLDER_PREFIX) => {
                *s = self.restore(s, extra)?.0;
            }
            Value::Array(items) => {
                for item in items {
                    self.unmask_json(item, extra)?;
                }
            }
            Value::Object(map) => {
                for item in map.values_mut() {
                    self.unmask_json(item, extra)?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub fn stream_unmasker(&self, max_expansion: usize) -> StreamUnmasker<'_> {
        StreamUnmasker {
            vault: self,
            extra: max_expansion,
            pending: String::new(),
        }
    }
}

pub struct StreamUnmasker<'a> {
    vault: &'a SecretVault,
    pending: String,
    extra: usize,
}

impl StreamUnmasker<'_> {
    pub fn push(&mut self, chunk: &str) -> Result<String, &'static str> {
        if self.vault.is_empty() || (self.pending.is_empty() && chunk.is_empty()) {
            return Ok(chunk.to_string());
        }
        let mut combined = String::with_capacity(self.pending.len() + chunk.len());
        combined.push_str(&self.pending);
        combined.push_str(chunk);
        self.pending.clear();

        let (unmasked, last_replaced_end) = self.vault.restore(&combined, &mut self.extra)?;
        let cut = find_trailing_partial_cut(&unmasked, last_replaced_end);
        if cut < unmasked.len() {
            self.pending.push_str(&unmasked[cut..]);
            Ok(unmasked[..cut].to_string())
        } else {
            Ok(unmasked)
        }
    }

    pub fn flush(&mut self) -> String {
        // Only incomplete placeholder prefixes are retained across chunks.
        std::mem::take(&mut self.pending)
    }
}

fn is_partial_placeholder_prefix(candidate: &str) -> bool {
    if candidate.is_empty() || candidate.len() > MAX_PARTIAL_PREFIX_LEN {
        return false;
    }
    if candidate.len() <= SECRET_PLACEHOLDER_PREFIX.len() {
        return SECRET_PLACEHOLDER_PREFIX.starts_with(candidate);
    }
    PARTIAL_TAIL_DIGITS_RE.is_match(candidate)
}

fn find_trailing_partial_cut(text: &str, min_index: usize) -> usize {
    let min_start = text.len().saturating_sub(MAX_PARTIAL_PREFIX_LEN);
    let start = min_index.max(min_start);
    for (idx, ch) in text.char_indices() {
        if idx >= start && ch == '_' && is_partial_placeholder_prefix(&text[idx..]) {
            return idx;
        }
    }
    text.len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn masks_and_restores_tokens_and_url_credentials_deterministically() {
        let mut vault = SecretVault::new();
        let token = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456";
        let url = "postgres://admin:superSecretPass99@db.internal:5432/app";
        let masked = vault.mask_text(&format!("key={token} url={url} repeat={token}"));
        assert!(!masked.contains(token));
        assert!(!masked.contains("superSecretPass99"));
        assert_eq!(vault.len(), 2);
        assert_eq!(
            vault.restore(&masked, &mut 1024).unwrap().0,
            format!("key={token} url={url} repeat={token}")
        );
    }

    #[test]
    fn stream_unmasker_handles_split_placeholder_chunks() {
        let mut vault = SecretVault::new();
        let secret = "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD";
        let masked = vault.mask_text(&format!("token is {secret}!"));
        assert!(masked.contains("__KIPIVO_SECRET_1__"));

        let mut stream = vault.stream_unmasker(1024);
        let mut restored = String::new();
        for ch in masked.chars() {
            let mut buf = [0u8; 4];
            restored.push_str(&stream.push(ch.encode_utf8(&mut buf)).unwrap());
        }
        restored.push_str(&stream.flush());
        assert_eq!(restored, format!("token is {secret}!"));
    }

    #[test]
    fn masks_and_unmasks_nested_json_values() {
        let mut vault = SecretVault::new();
        let aws = "AKIAIOSFODNN7EXAMPLE";
        let input = json!({ "env": [aws, 42] });
        let mut masked = vault.mask_json(&input);
        assert_ne!(masked, input);
        vault.unmask_json(&mut masked, &mut 1024).unwrap();
        assert_eq!(masked, input);
    }

    #[test]
    fn enforces_one_expansion_budget_across_events_and_nested_arguments() {
        let mut vault = SecretVault::new();
        let token = vault.placeholder_for(&"x".repeat(1024));
        let mut stream = vault.stream_unmasker(1024);
        assert_eq!(stream.push(&token).unwrap().len(), 1024);
        assert!(stream.push(&token).is_err());
        let mut args = json!({"items": [token, token]});
        assert!(vault.unmask_json(&mut args, &mut 1024).is_err());
    }
}
