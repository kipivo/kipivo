//! Shared `providers.json` persistence for the Rust core and CLI.

use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

pub use kipivo_agent::types::ProviderConfig;
use kipivo_agent::types::{ProviderApi, ReasoningEffort};
use serde::{Deserialize, Serialize};

const PROVIDERS_FILE: &str = "providers.json";
const PROVIDERS_LOCK_FILE: &str = ".providers.lock";
const MAX_PROVIDERS: usize = 32;
pub const MAX_API_KEY_BYTES: usize = 4096;
const LOCK_DEADLINE: Duration = Duration::from_secs(5);
const STALE_LOCK_AGE: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredProvider {
    pub id: String,
    pub name: String,
    pub model: String,
    #[serde(default = "default_api")]
    pub api: String,
    pub base_url: String,
    #[serde(default = "default_context_window")]
    pub context_window: usize,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub has_key: bool,
    #[serde(default)]
    pub reasoning_effort: ReasoningEffort,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fallback_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub disable_web_search: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicProvider {
    pub id: String,
    pub name: String,
    pub model: String,
    pub api: String,
    pub base_url: String,
    pub context_window: usize,
    pub has_key: bool,
    pub reasoning_effort: ReasoningEffort,
}

fn default_api() -> String {
    "openai-completions".into()
}

fn default_context_window() -> usize {
    128_000
}

pub fn parse_api(api: &str) -> Result<ProviderApi, String> {
    match api {
        "" | "openai-completions" | "open_ai_chat" => Ok(ProviderApi::OpenAiChat),
        "openai-responses" | "open_ai_responses" => Ok(ProviderApi::OpenAiResponses),
        "anthropic-messages" | "anthropic_messages" => Ok(ProviderApi::AnthropicMessages),
        "google-generative-ai" | "google_gemini" => Ok(ProviderApi::GoogleGemini),
        _ => Err("unsupported provider API".into()),
    }
}

fn normalize_api_name(api: &str) -> Result<String, String> {
    Ok(match parse_api(api)? {
        ProviderApi::OpenAiChat => "openai-completions",
        ProviderApi::OpenAiResponses => "openai-responses",
        ProviderApi::AnthropicMessages => "anthropic-messages",
        ProviderApi::GoogleGemini => "google-generative-ai",
    }
    .into())
}

fn validate_base_url(base_url: &str) -> Result<bool, String> {
    if base_url.is_empty()
        || base_url.chars().count() > 512
        || base_url.contains(['?', '#', '\\', '@'])
        || base_url.bytes().any(|b| !(0x21..=0x7e).contains(&b))
    {
        return Err("invalid base_url".into());
    }
    let parsed = reqwest::Url::parse(base_url).map_err(|_| "invalid base_url".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("base_url must not contain credentials".into());
    }
    let host = parsed.host_str().ok_or("base_url missing host")?;
    let local = host == "127.0.0.1" || host == "[::1]" || host.eq_ignore_ascii_case("localhost");
    if parsed.scheme() != "https" && !(local && parsed.scheme() == "http") {
        return Err("base_url must use https:// (or http:// on localhost)".into());
    }
    Ok(local)
}

fn validate_api_key(key: &str, local: bool) -> Result<(), String> {
    if key.len() > MAX_API_KEY_BYTES || key.bytes().any(|b| !(0x21..=0x7e).contains(&b)) {
        return Err("api_key contains invalid characters or exceeds 4096 bytes".into());
    }
    if !local && key.is_empty() {
        return Err("api_key is required for non-local base_url".into());
    }
    Ok(())
}

struct LockGuard {
    path: PathBuf,
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn lock_providers(data_dir: &Path) -> Result<LockGuard, String> {
    crate::storage::ensure_private_dir(data_dir)?;
    let lock_path = data_dir.join(PROVIDERS_LOCK_FILE);
    let deadline = Instant::now() + LOCK_DEADLINE;
    let mut wait = Duration::from_millis(10);
    loop {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        match opts.open(&lock_path) {
            Ok(_) => return Ok(LockGuard { path: lock_path }),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                if let Ok(meta) = fs::symlink_metadata(&lock_path) {
                    if !meta.is_file() {
                        return Err("invalid providers lockfile".into());
                    }
                    if let Ok(modified) = meta.modified()
                        && SystemTime::now()
                            .duration_since(modified)
                            .unwrap_or_default()
                            > STALE_LOCK_AGE
                    {
                        let _ = fs::remove_file(&lock_path);
                        continue;
                    }
                }
                if Instant::now() >= deadline {
                    return Err("providers store busy".into());
                }
                std::thread::sleep(wait);
                wait = (wait * 2).min(Duration::from_millis(80));
            }
            Err(err) => return Err(format!("cannot lock providers store: {err}")),
        }
    }
}

impl StoredProvider {
    pub fn to_public(&self) -> PublicProvider {
        PublicProvider {
            id: self.id.clone(),
            name: self.name.clone(),
            model: self.model.clone(),
            api: self.api.clone(),
            base_url: self.base_url.clone(),
            context_window: self.context_window,
            has_key: !self.api_key.is_empty(),
            reasoning_effort: self.reasoning_effort,
        }
    }

    pub fn to_agent_config(&self) -> Result<ProviderConfig, String> {
        Ok(ProviderConfig {
            api: parse_api(&self.api)?,
            base_url: self.base_url.clone(),
            api_key: self.api_key.clone(),
            model: self.model.clone(),
            context_window: Some(self.context_window),
            max_tokens: None,
            reasoning_effort: self.reasoning_effort,
        })
    }
}

fn validate_connection(
    name: &str,
    model: &str,
    base_url: &str,
    api_key: &str,
    context_window: usize,
) -> Result<(), String> {
    if name.trim().is_empty() || name.chars().count() > 64 {
        return Err("provider name must be 1..=64 characters".into());
    }
    if model.is_empty()
        || model.len() > 188
        || !model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./:@+-".contains(&b))
    {
        return Err("invalid model name".into());
    }
    let local = validate_base_url(base_url)?;
    validate_api_key(api_key, local)?;
    if !(8192..=2_000_000).contains(&context_window) {
        return Err("context_window must be between 8192 and 2000000".into());
    }
    Ok(())
}

fn validate_providers(items: &mut [StoredProvider]) -> Result<(), String> {
    if items.len() > MAX_PROVIDERS {
        return Err("maximum of 32 providers exceeded".into());
    }
    for item in items.iter_mut() {
        if item.id.len() != 36
            || !item
                .id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')
        {
            return Err("invalid provider ID".into());
        }
        item.api = normalize_api_name(&item.api)?;
        item.has_key = !item.api_key.is_empty();
        validate_connection(
            &item.name,
            &item.model,
            &item.base_url,
            &item.api_key,
            item.context_window,
        )?;
    }
    for (i, item) in items.iter().enumerate() {
        if items[..i].iter().any(|other| item.id == other.id) {
            return Err("duplicate provider ID".into());
        }
        if item.fallback_ids.len() > 3
            || item.fallback_ids.iter().enumerate().any(|(i, id)| {
                id == &item.id
                    || item.fallback_ids[..i].contains(id)
                    || !items.iter().any(|other| &other.id == id)
            })
        {
            return Err("invalid fallback provider".into());
        }
    }
    Ok(())
}

pub fn load_providers(data_dir: &Path) -> Result<Vec<StoredProvider>, String> {
    let path = data_dir.join(PROVIDERS_FILE);
    let Some(raw) = crate::storage::read_bounded(&path, 512 * 1024)? else {
        return Ok(Vec::new());
    };
    let mut items: Vec<StoredProvider> =
        serde_json::from_str(&raw).map_err(|_| "invalid providers.json")?;
    validate_providers(&mut items)?;
    Ok(items)
}

fn save_providers(data_dir: &Path, items: &[StoredProvider]) -> Result<(), String> {
    crate::storage::ensure_private_dir(data_dir)?;
    let encoded =
        serde_json::to_vec_pretty(items).map_err(|e| format!("encode providers.json: {e}"))?;
    crate::storage::write_atomic_private(&data_dir.join(PROVIDERS_FILE), &encoded)
}

pub fn list_public(data_dir: &Path) -> Result<Vec<PublicProvider>, String> {
    Ok(load_providers(data_dir)?
        .into_iter()
        .map(|p| p.to_public())
        .collect())
}

pub fn add_provider(
    data_dir: &Path,
    name: String,
    model: String,
    base_url: String,
    api: String,
    api_key: String,
    context_window: usize,
) -> Result<PublicProvider, String> {
    let name = name.trim().to_string();
    let model = model.trim().to_string();
    let base_url = base_url.trim().trim_end_matches('/').to_string();
    let api_key = api_key.trim().to_string();
    validate_connection(&name, &model, &base_url, &api_key, context_window)?;
    let normalized_api = normalize_api_name(&api)?;
    let _lock = lock_providers(data_dir)?;
    let mut items = load_providers(data_dir)?;
    if items.len() >= MAX_PROVIDERS {
        return Err("maximum of 32 providers reached".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let entry = StoredProvider {
        id,
        name,
        model,
        api: normalized_api,
        base_url,
        context_window,
        has_key: !api_key.is_empty(),
        api_key,
        reasoning_effort: ReasoningEffort::Off,
        fallback_ids: Vec::new(),
        disable_web_search: false,
    };
    let public = entry.to_public();
    // The first saved connection is the implicit CLI default.
    items.push(entry);
    save_providers(data_dir, &items)?;
    Ok(public)
}

// A display name is not a unique identifier. All CLI actions must select
// the same connection and never modify several profiles for one argument.
fn select_provider(items: &[StoredProvider], selector: &str) -> Result<Option<usize>, String> {
    if let Some(i) = items.iter().position(|p| p.id == selector) {
        return Ok(Some(i));
    }
    let mut names = items
        .iter()
        .enumerate()
        .filter(|(_, p)| p.name.eq_ignore_ascii_case(selector));
    let index = names.next().map(|(i, _)| i);
    if names.next().is_some() {
        return Err("ambiguous provider name; select by ID".into());
    }
    Ok(index)
}

pub fn remove_provider(data_dir: &Path, selector: &str) -> Result<bool, String> {
    let _lock = lock_providers(data_dir)?;
    let mut items = load_providers(data_dir)?;
    let Some(index) = select_provider(&items, selector)? else {
        return Ok(false);
    };
    let removed = items.remove(index);
    for item in &mut items {
        item.fallback_ids.retain(|id| id != &removed.id);
    }
    save_providers(data_dir, &items)?;
    Ok(true)
}

// Resolve the public identity and credentials from a single store snapshot.
// A caller can pin this identity across turns without retaining API keys.
pub fn resolve_chain(
    data_dir: &Path,
    selector: Option<&str>,
) -> Result<(PublicProvider, Vec<ProviderConfig>), String> {
    let items = load_providers(data_dir)?;
    let primary = match selector {
        Some(sel) if !sel.is_empty() => {
            &items[select_provider(&items, sel)?.ok_or("provider not found")?]
        }
        _ => items
            .first()
            .ok_or("no provider configured; run `kipivo provider add` first")?,
    };
    let mut chain = vec![primary.to_agent_config()?];
    for fid in &primary.fallback_ids {
        if let Some(fb) = items.iter().find(|p| &p.id == fid) {
            chain.push(fb.to_agent_config()?);
        }
    }
    Ok((primary.to_public(), chain))
}

#[cfg(test)]
mod tests;
