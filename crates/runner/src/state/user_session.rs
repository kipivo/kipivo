use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::fs::File;

use super::{Home, atomic_write, private_file, remove_file};
use crate::{api_url, wire::valid_id};

const FILE: &str = "user-session.json";

#[derive(Deserialize, Serialize)]
pub struct UserSession {
    pub api_url: String,
    pub access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
}

impl UserSession {
    fn validate(&self) -> Result<()> {
        api_url(&self.api_url)?;
        ensure!(
            !self.access_token.starts_with("kr_")
                && (16..=512).contains(&self.access_token.len())
                && self.access_token.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'%')
                }),
            "invalid user session token"
        );
        ensure!(
            self.workspace_id.as_deref().is_none_or(valid_id),
            "invalid default workspace ID"
        );
        Ok(())
    }
}

impl Home {
    pub fn user_session(&self) -> Result<Option<UserSession>> {
        let Some(file) = private_file(&self.0.join(FILE))? else {
            return Ok(None);
        };
        let session: UserSession = serde_json::from_reader(file)
            .map_err(|_| anyhow::anyhow!("invalid user session file"))?;
        session.validate()?;
        Ok(Some(session))
    }

    // Hold this guard across revocation/removal or replacement to serialize CLI credential changes.
    pub fn user_session_lock(&self) -> Result<File> {
        let lock = self.lock_file("user-session.lock")?;
        lock.lock().context("lock user session")?;
        Ok(lock)
    }

    pub fn save_user_session(&self, session: &UserSession) -> Result<()> {
        session.validate()?;
        atomic_write(&self.0.join(FILE), &serde_json::to_vec(session)?)
    }

    pub fn remove_user_session(&self) -> Result<()> {
        remove_file(&self.0.join(FILE))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Credentials;
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
    };

    #[test]
    fn user_storage_rejects_runner_tokens_and_unsafe_files() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let home = Home::new(temp.path().into())?;
        let mut value = UserSession {
            api_url: "http://127.0.0.1:3000".into(),
            access_token: "kr_fixtureRunnerTokenDontReuse".into(),
            workspace_id: None,
        };
        home.save_credentials(&Credentials {
            api_url: value.api_url.clone(),
            runner_token: value.access_token.clone(),
        })?;
        assert!(home.save_user_session(&value).is_err());
        assert!(home.user_session()?.is_none());

        value.access_token = "separateFixtureUserToken123".into();
        home.save_user_session(&value)?;
        let file = home.path().join(FILE);
        assert_eq!(file.metadata()?.permissions().mode() & 0o7777, 0o600);
        assert_eq!(
            home.user_session()?.unwrap().access_token,
            value.access_token
        );
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644))?;
        assert!(home.user_session().is_err());
        home.remove_user_session()?;
        symlink(home.path().join("credentials"), &file)?;
        assert!(home.user_session().is_err());
        home.remove_user_session()?;
        assert!(home.credentials()?.is_some());
        Ok(())
    }
}
