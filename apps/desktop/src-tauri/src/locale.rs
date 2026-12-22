//! Native strings are selected per request. The main and settings windows can
//! issue commands concurrently, so neither should change a process-wide locale.

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize, specta::Type)]
pub enum DialogLocale {
    #[serde(rename = "en")]
    English,
    #[serde(rename = "zh-CN")]
    Chinese,
}

pub struct Confirmation {
    pub warning: String,
    pub approve: String,
    pub cancel: String,
}

impl DialogLocale {
    fn tag(self) -> &'static str {
        match self {
            Self::English => "en",
            Self::Chinese => "zh-CN",
        }
    }

    fn text(self, key: &'static str) -> String {
        rust_i18n::t!(key, locale = self.tag()).into_owned()
    }

    pub fn settings_title(self) -> String {
        self.text("settings.title")
    }

    fn confirmation(self, warning: &'static str, approve: &'static str) -> Confirmation {
        Confirmation {
            warning: self.text(warning),
            approve: self.text(approve),
            cancel: self.text("cancel"),
        }
    }

    pub fn patch(self) -> Confirmation {
        self.confirmation("patch.warning", "patch.approve")
    }

    pub fn workspace_write(self) -> Confirmation {
        self.confirmation("workspaceWrite.warning", "workspaceWrite.approve")
    }

    pub fn full_access(self) -> Confirmation {
        self.confirmation("fullAccess.warning", "fullAccess.approve")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc;
    use serde_json::{Value, json};
    use std::{fs, path::Path};

    #[test]
    fn each_ipc_locale_has_complete_native_copy_without_fallback() {
        let locales = ipc::samples!(DialogLocale { English, Chinese });
        assert_eq!(json!(locales), ipc::contract()["dialogLocales"]);
        let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("locales");
        for locale in locales {
            assert_eq!(json!(locale), locale.tag());
            let path = directory.join(format!("{}.json", locale.tag()));
            let catalog: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
            let title = locale.settings_title();
            assert_eq!(title, catalog["settings"]["title"]);
            assert!(!title.trim().is_empty());
            for (key, prompt) in [
                ("patch", locale.patch()),
                ("workspaceWrite", locale.workspace_write()),
                ("fullAccess", locale.full_access()),
            ] {
                assert_eq!(prompt.warning, catalog[key]["warning"]);
                assert_eq!(prompt.approve, catalog[key]["approve"]);
                assert_eq!(prompt.cancel, catalog["cancel"]);
                assert!(!prompt.warning.trim().is_empty());
                assert!(!prompt.approve.trim().is_empty());
                assert!(!prompt.cancel.trim().is_empty());
                assert_ne!(prompt.approve, prompt.cancel);
            }
        }
    }
}
