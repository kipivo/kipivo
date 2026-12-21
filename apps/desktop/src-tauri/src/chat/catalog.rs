//! Restrict catalog metadata at the IPC boundary. In particular the bundled
//! catalog also contains long instructions that must never reach the UI.
use kipivo_agent::CatalogSource;
use serde::{Deserialize, Serialize};

#[derive(Serialize, specta::Type)]
#[serde(untagged)]
pub enum Catalog {
    Bundled { models: Vec<Model> },
    Installed { table: String },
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
        CatalogSource::Pi => Some(Catalog::Installed {
            table: String::from_utf8(bytes).ok()?,
        }),
    }
}
