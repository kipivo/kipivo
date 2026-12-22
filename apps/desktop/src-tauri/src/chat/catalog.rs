//! Restrict catalog metadata at the IPC boundary. In particular the bundled
//! catalog also contains long instructions that must never reach the UI.
use kipivo_agent::CatalogSource;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Serialize, specta::Type)]
#[serde(untagged)]
pub enum Catalog {
    Bundled { models: Vec<Model> },
    Pi { pi: Vec<PiModel> },
    Installed { table: String },
}

#[derive(Serialize, specta::Type)]
pub struct PiModel {
    provider: String,
    id: String,
    rank: Option<f64>,
    images: bool,
    reasoning: bool,
    thinking: BTreeMap<String, bool>,
}

// A Pi model may include private endpoints, headers and provider-specific values.
// Only expose the availability of public levels. A missing key differs from null.
fn pi_model(model: &Value) -> Option<PiModel> {
    let mut thinking = BTreeMap::new();
    for level in ["off", "minimal", "low", "medium", "high", "xhigh", "max"] {
        if let Some(value) = model["thinkingLevelMap"].get(level) {
            thinking.insert(level.to_owned(), !value.is_null());
        }
    }
    Some(PiModel {
        provider: model["provider"].as_str()?.to_owned(),
        id: model["id"].as_str()?.to_owned(),
        rank: model["rank"].as_f64(),
        images: model["input"]
            .as_array()
            .is_some_and(|inputs| inputs.iter().any(|input| input == "image")),
        reasoning: model["reasoning"] == true,
        thinking,
    })
}

fn pi_catalog(bytes: &[u8]) -> Option<Catalog> {
    let reply = bytes
        .split(|byte| *byte == b'\n')
        .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
        .find(|v| v["type"] == "response" && v["id"] == "catalog")?;
    if reply["command"] != "get_available_models" || reply["success"] != true {
        return None;
    }
    let models = reply["data"]["models"].as_array()?;
    Some(Catalog::Pi {
        pi: models.iter().filter_map(pi_model).collect(),
    })
}

#[derive(Deserialize, Serialize, specta::Type)]
pub struct Model {
    slug: String,
    display_name: String,
    visibility: String,
    priority: u32,
    default_reasoning_level: Option<String>,
    #[serde(default)]
    supported_reasoning_levels: Vec<Level>,
    #[serde(default)]
    additional_speed_tiers: Vec<String>,
}

#[derive(Deserialize, Serialize, specta::Type)]
struct Level {
    effort: String,
}

pub fn project(source: CatalogSource, bytes: Vec<u8>) -> Option<Catalog> {
    match source {
        CatalogSource::Codex => {
            #[derive(Deserialize)]
            struct Bundled {
                models: Vec<Model>,
            }
            let Bundled { models } = serde_json::from_slice(&bytes).ok()?;
            Some(Catalog::Bundled { models })
        }
        CatalogSource::Pi => pi_catalog(&bytes),
        CatalogSource::PiList => Some(Catalog::Installed {
            table: String::from_utf8(bytes).ok()?,
        }),
    }
}
