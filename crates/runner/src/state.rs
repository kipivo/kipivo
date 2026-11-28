use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use url::Url;

use crate::wire::valid_id;

#[derive(Clone)]
pub struct Home(pub(crate) PathBuf);

#[derive(Deserialize, Serialize)]
pub struct Credentials {
    pub api_url: String,
    pub runner_token: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Binding {
    pub local_path: PathBuf,
    pub repo_url: String,
    pub default_branch: String,
}

#[derive(Default, Deserialize, Serialize)]
struct Config {
    projects: BTreeMap<String, Binding>,
}

impl Home {
    pub fn discover() -> Result<Self> {
        let root = std::env::var_os("KIPIVO_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::home_dir().map(|home| home.join(".kipivo")))
            .context("cannot locate Kipivo home")?;
        Self::new(root)
    }

    pub fn new(root: PathBuf) -> Result<Self> {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&root)?;
        Ok(Self(root.canonicalize()?))
    }

    pub fn credentials(&self) -> Result<Option<Credentials>> {
        let file = match File::open(self.0.join("credentials")) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let metadata = file.metadata()?;
        ensure!(
            metadata.is_file() && metadata.permissions().mode() & 0o777 == 0o600,
            "credentials must be a regular file with permissions 0600"
        );
        serde_json::from_reader(file)
            .map(Some)
            .map_err(|_| anyhow::anyhow!("invalid credentials file"))
    }

    pub fn save_credentials(&self, credentials: &Credentials) -> Result<()> {
        api_url(&credentials.api_url)?;
        atomic_write(
            &self.0.join("credentials"),
            &serde_json::to_vec(credentials)?,
        )
    }

    /// Install desktop enrollment without replacing credentials written by another process.
    pub fn save_credentials_if_absent(&self, credentials: &Credentials) -> Result<bool> {
        api_url(&credentials.api_url)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.0)?;
        serde_json::to_writer(&mut file, credentials)?;
        file.as_file().sync_all()?;
        match file.persist_noclobber(self.0.join("credentials")) {
            Ok(_) => Ok(true),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
            Err(error) => Err(error.error.into()),
        }
    }

    pub fn bindings(&self) -> Result<BTreeMap<String, Binding>> {
        match fs::read_to_string(self.0.join("config.toml")) {
            Ok(text) => Ok(toml::from_str::<Config>(&text)?.projects),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn bind(&self, project: String, binding: Binding) -> Result<()> {
        ensure!(valid_id(&project), "invalid project ID");
        let lock = self.lock_file("config.lock")?;
        lock.lock()?;
        let mut projects = self.bindings()?;
        projects.insert(project, binding);
        atomic_write(
            &self.0.join("config.toml"),
            toml::to_string(&Config { projects })?.as_bytes(),
        )
    }

    fn lock_file(&self, name: &str) -> Result<File> {
        Ok(OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(self.0.join(name))?)
    }

    pub(crate) fn daemon_lock(&self) -> Result<Option<File>> {
        let file = self.lock_file("daemon.lock")?;
        match file.try_lock() {
            Ok(()) => Ok(Some(file)),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(error)) => Err(error.into()),
        }
    }

    pub fn daemon_running(&self) -> Result<bool> {
        Ok(self.daemon_lock()?.is_none())
    }

    pub(crate) async fn worktree(&self, project: &str, run: &str) -> Result<PathBuf> {
        ensure!(valid_id(project) && valid_id(run), "invalid worktree ID");
        let root = if let Some(worktrees) = crate::process::sandbox_worktrees() {
            let root = worktrees.join(project);
            let mut create = crate::process::command("/bin/mkdir", Path::new("/"));
            create.args(["-p", "--"]).arg(&root);
            crate::process::complete(
                crate::process::run(
                    create,
                    None,
                    1024,
                    std::time::Duration::from_secs(5),
                    &tokio_util::sync::CancellationToken::new(),
                )
                .await,
            )?;
            root
        } else {
            let root = self.0.join("worktrees").join(project);
            fs::create_dir_all(&root)?;
            root
        };
        ensure!(
            root.canonicalize()? == root,
            "worktree parent must not contain symlinks"
        );
        Ok(root.join(run))
    }
}

pub fn api_url(value: &str) -> Result<Url> {
    runner_api_url(value, false)
}

pub(crate) fn runner_api_url(value: &str, docker_mock: bool) -> Result<Url> {
    let url = Url::parse(value).map_err(|_| anyhow::anyhow!("invalid API URL"))?;
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && url.path() == "/",
        "API URL must be an origin without credentials"
    );
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    let docker_host = docker_mock && url.host_str() == Some("host.docker.internal");
    if url.scheme() != "https" && !(url.scheme() == "http" && (loopback || docker_host)) {
        bail!("API URL must use HTTPS, except on loopback");
    }
    Ok(url)
}

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().context("missing parent directory")?;
    let mut tempfile = tempfile::NamedTempFile::new_in(parent)?;
    tempfile.write_all(bytes)?;
    tempfile.as_file().sync_all()?;
    tempfile.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod api_url_tests {
    use super::*;

    #[test]
    fn only_opted_in_docker_mock_can_use_the_host_gateway_over_http() {
        assert!(api_url("http://host.docker.internal:3000").is_err());
        assert!(runner_api_url("http://host.docker.internal:3000", true).is_ok());
        assert!(runner_api_url("http://host.docker.internal.example:3000", true).is_err());
        assert!(runner_api_url("http://user@host.docker.internal:3000", true).is_err());
    }
}
