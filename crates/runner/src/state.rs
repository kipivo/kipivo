use anyhow::{Context, Result, ensure};
use rustix::fs::OFlags;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use crate::{api_url, wire::valid_id};

#[derive(Clone)]
pub struct Home(pub(crate) PathBuf);

#[derive(Deserialize, Serialize)]
pub struct Credentials {
    pub api_url: String,
    pub runner_token: String,
}

#[derive(Deserialize)]
struct StoredCredentials {
    #[serde(flatten)]
    credentials: Credentials,
    runner_id: Option<serde_json::Value>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Binding {
    pub local_path: PathBuf,
    pub repo_url: String,
    pub default_branch: String,
}

#[derive(Default, Deserialize, Serialize)]
struct Config {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    labels: Vec<String>,
    #[serde(default)]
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
        Ok(self
            .credentials_and_runner()?
            .map(|(credentials, _)| credentials))
    }

    pub fn credentials_mode(&self) -> Result<Option<u32>> {
        match self.0.join("credentials").symlink_metadata() {
            Ok(meta) if meta.is_file() => Ok(Some(meta.permissions().mode() & 0o7777)),
            Ok(_) => anyhow::bail!("credentials must be a regular file"),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn credentials_and_runner(&self) -> Result<Option<(Credentials, Option<String>)>> {
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
            .open(self.0.join("credentials"))
        {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let metadata = file.metadata()?;
        ensure!(
            metadata.is_file() && metadata.permissions().mode() & 0o7777 == 0o600,
            "credentials must be a regular file with permissions 0600"
        );
        let stored: StoredCredentials = serde_json::from_reader(file)
            .map_err(|_| anyhow::anyhow!("invalid credentials file"))?;
        let runner_id = stored
            .runner_id
            .as_ref()
            .and_then(serde_json::Value::as_str)
            .filter(|id| valid_id(id))
            .map(str::to_owned);
        Ok(Some((stored.credentials, runner_id)))
    }

    pub fn save_credentials(&self, credentials: &Credentials) -> Result<()> {
        api_url(&credentials.api_url)?;
        atomic_write(
            &self.0.join("credentials"),
            &serde_json::to_vec(credentials)?,
        )
    }

    pub fn save_registered_credentials(
        &self,
        credentials: &Credentials,
        runner_id: &str,
    ) -> Result<()> {
        ensure!(valid_id(runner_id), "invalid runner ID");
        api_url(&credentials.api_url)?;
        #[derive(Serialize)]
        struct Enrollment<'a> {
            #[serde(flatten)]
            credentials: &'a Credentials,
            runner_id: &'a str,
        }
        atomic_write(
            &self.0.join("credentials"),
            &serde_json::to_vec(&Enrollment {
                credentials,
                runner_id,
            })?,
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

    fn config(&self) -> Result<Config> {
        match fs::read_to_string(self.0.join("config.toml")) {
            Ok(text) => Ok(toml::from_str(&text)?),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Config::default()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn bindings(&self) -> Result<BTreeMap<String, Binding>> {
        Ok(self.config()?.projects)
    }

    pub(crate) fn labels(&self) -> Result<Vec<String>> {
        Ok(self.config()?.labels)
    }

    pub fn bind(&self, project: String, binding: Binding) -> Result<()> {
        ensure!(valid_id(&project), "invalid project ID");
        let lock = self.lock_file("config.lock")?;
        lock.lock()?;
        let mut config = self.config()?;
        config.projects.insert(project, binding);
        atomic_write(
            &self.0.join("config.toml"),
            toml::to_string(&config)?.as_bytes(),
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
        let file = match OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
            .open(self.0.join("daemon.lock"))
        {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error.into()),
        };
        ensure!(file.metadata()?.is_file(), "invalid daemon lock");
        match file.try_lock() {
            Ok(()) => Ok(false),
            Err(std::fs::TryLockError::WouldBlock) => Ok(true),
            Err(std::fs::TryLockError::Error(error)) => Err(error.into()),
        }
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

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().context("missing parent directory")?;
    let mut tempfile = tempfile::NamedTempFile::new_in(parent)?;
    tempfile.write_all(bytes)?;
    tempfile.as_file().sync_all()?;
    tempfile.persist(path)?;
    Ok(())
}
