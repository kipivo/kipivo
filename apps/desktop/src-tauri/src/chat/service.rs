//! The WebView can name a project it picked, never a path, IPC endpoint or access grant.
use super::{Chat, ChatError, TurnError, background, library};
use crate::private_fs::{
    PRIVATE_MODE_MASK, PROFILE_MODE_MASK, check_dir, check_private_file, ensure_dir,
};
use kipivo_agent::AgentError;
use std::{
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    time::{sleep, timeout},
};

#[derive(serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum TaskAction {
    Sync {
        cursor: Option<String>,
    },
    Start {},
    Stop {},
    Submit {
        id: String,
        project: String,
        provider: String,
        title: String,
        goal: String,
        due_at: Option<f64>,
    },
    Get {
        id: String,
    },
    Cancel {
        id: String,
        attempt: u32,
    },
    Retry {
        id: String,
        attempt: u32,
    },
    Remove {
        id: String,
        attempt: u32,
    },
}

const MAX_TITLE_UTF16: usize = 100;
const MAX_TIMESTAMP_MS: f64 = 8_640_000_000_000_000.0;
const MAX_REQUEST_BYTES: usize = 256 * 1024;
const MAX_RESPONSE_BYTES: u64 = 2 * 1024 * 1024;

fn uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

fn authorize(chat: &Chat, owner: &str, action: &mut TaskAction) -> Result<(), ChatError> {
    library::check_owner(owner)?;
    if chat.workspace()? != owner {
        return Err(ChatError::AccessRequired);
    }
    let valid = match action {
        TaskAction::Sync { cursor } => cursor.as_ref().is_none_or(|s| {
            s.len() <= 54
                && s.split_once(':').is_some_and(|(epoch, revision)| {
                    uuid(epoch)
                        && !revision.is_empty()
                        && revision.len() <= 16
                        && revision.bytes().all(|c| c.is_ascii_digit())
                })
        }),
        TaskAction::Start {} | TaskAction::Stop {} => true,
        TaskAction::Get { id } => uuid(id),
        TaskAction::Cancel { id, attempt }
        | TaskAction::Retry { id, attempt }
        | TaskAction::Remove { id, attempt } => uuid(id) && *attempt > 0,
        TaskAction::Submit {
            id,
            project,
            provider,
            title,
            goal,
            due_at,
        } => {
            let (root, _) = chat.project(project)?;
            *project = root.to_str().ok_or(ChatError::FolderOpenFailed)?.to_owned();
            uuid(id)
                && uuid(provider)
                && title.encode_utf16().count() <= MAX_TITLE_UTF16
                && !goal.trim().is_empty()
                && goal.chars().count() <= kipivo_agent::MAX_PROMPT_CHARS
                && due_at.is_none_or(|t| t.fract() == 0.0 && (0.0..=MAX_TIMESTAMP_MS).contains(&t))
        }
    };
    if valid {
        Ok(())
    } else {
        Err(ChatError::ChatUnavailable)
    }
}

// Only a private directory created by the local service can advertise an endpoint.
fn key(profile: &Path) -> io::Result<String> {
    let directory = profile.join("tasks-v1");
    let marker = directory.join("endpoint");
    check_dir(profile, PROFILE_MODE_MASK)?;
    check_dir(&directory, PRIVATE_MODE_MASK)?;
    let info = marker.symlink_metadata()?;
    check_private_file(&info, Some(64))?;
    if info.len() != 64 {
        return Err(ErrorKind::InvalidData.into());
    }
    let value = std::fs::read_to_string(marker)?;
    if value.len() != 64
        || !value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(value)
}

async fn read_key(profile: PathBuf) -> Result<Option<String>, ChatError> {
    background(move || match key(&profile) {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        _ => Err(ChatError::ChatUnavailable),
    })
    .await
}

#[cfg(unix)]
async fn connect(profile: &Path, _key: &str) -> io::Result<tokio::net::UnixStream> {
    tokio::net::UnixStream::connect(profile.join("tasks-v1/ipc")).await
}

#[cfg(windows)]
async fn connect(
    _profile: &Path,
    key: &str,
) -> io::Result<tokio::net::windows::named_pipe::NamedPipeClient> {
    tokio::net::windows::named_pipe::ClientOptions::new()
        .open(format!(r"\\.\pipe\kipivo-{}", &key[..16]))
}

struct Request<'a> {
    chat: &'a Chat,
    profile: &'a Path,
    owner: &'a str,
    action: &'a TaskAction,
}

const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(6);
// Matches packages/link/src/endpoint.ts `startupMs` so either host can wait for the other's launch.
const STARTUP_TIMEOUT: Duration = Duration::from_secs(30);
const LAUNCH_RESERVATION_TTL: Duration = Duration::from_secs(30);

struct LaunchReservation(PathBuf);

impl Drop for LaunchReservation {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

// Coordinate daemon launch with the TypeScript link client's `tasks-v1/starting`
// reservation file so CLI and Desktop do not race to spawn duplicate daemons.
fn reserve_launch(profile: &Path) -> io::Result<Option<LaunchReservation>> {
    let dir = profile.join("tasks-v1");
    ensure_dir(profile, PROFILE_MODE_MASK, false)?;
    ensure_dir(&dir, PRIVATE_MODE_MASK, false)?;
    let marker = dir.join("starting");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    match options.open(&marker) {
        Ok(_) => Ok(Some(LaunchReservation(marker))),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {
            if let Ok(info) = marker.symlink_metadata()
                && info.is_file()
                && info
                    .modified()
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age > LAUNCH_RESERVATION_TTL)
            {
                let _ = std::fs::remove_file(&marker);
            }
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

impl Request<'_> {
    // Startup and connecting both yield. A picker reset or account switch during
    // either wait must invalidate any request the host has not sent yet.
    fn check_workspace(&self) -> Result<(), ChatError> {
        if self.chat.workspace()? != self.owner {
            return Err(ChatError::AccessRequired);
        }
        if let TaskAction::Submit { project, .. } = self.action {
            self.chat
                .project(&super::session::project_key(Path::new(project)))?;
        }
        Ok(())
    }

    async fn exchange(&self, key: &str) -> Result<Option<String>, AgentError> {
        timeout(EXCHANGE_TIMEOUT, self.exchange_inner(key))
            .await
            .map_err(|_| AgentError::ProcessTimeout)?
    }

    async fn exchange_inner(&self, key: &str) -> Result<Option<String>, AgentError> {
        use AgentError::ProcessFailed;
        let mut stream = match connect(self.profile, key).await {
            Ok(stream) => stream,
            Err(e) if matches!(e.kind(), ErrorKind::ConnectionRefused | ErrorKind::NotFound) => {
                return Ok(None);
            }
            Err(_) => return Err(ProcessFailed),
        };
        let mut packet = serde_json::to_vec(&serde_json::json!({
            "version": 1, "key":key, "owner": self.owner, "action": self.action,
        }))
        .map_err(|_| ProcessFailed)?;
        packet.push(b'\n');
        if packet.len() > MAX_REQUEST_BYTES {
            return Err(AgentError::EventTooLarge);
        }
        self.check_workspace().map_err(|_| ProcessFailed)?;
        // A disconnect after writing is an uncertain delivery. Do not resubmit it.
        stream.write_all(&packet).await.map_err(|_| ProcessFailed)?;
        let mut reply = String::new();
        BufReader::new(stream)
            .take(MAX_RESPONSE_BYTES)
            .read_line(&mut reply)
            .await
            .map_err(|_| ProcessFailed)?;
        if !reply.ends_with('\n') {
            return Err(ProcessFailed);
        }
        Ok(Some(reply))
    }

    async fn send(&self) -> Result<String, TurnError> {
        let read = || read_key(self.profile.to_owned());
        let previous = read().await?;
        if let Some(key) = &previous
            && let Some(response) = self.exchange(key).await.map_err(TurnError::Agent)?
        {
            return Ok(response);
        }
        if matches!(self.action, TaskAction::Stop {}) {
            if previous.is_none() {
                return Ok(r#"{"type":"ok"}"#.into());
            }
            self.check_workspace()?;
            let reply = kipivo_agent::stop_orphan(self.profile.to_owned(), self.owner)
                .await
                .map_err(TurnError::Agent)?;
            return String::from_utf8(reply)
                .map_err(|_| TurnError::Agent(AgentError::ProcessFailed));
        }
        let recover = matches!(self.action, TaskAction::Sync { .. }) && previous.is_some();
        if !recover
            && !matches!(
                self.action,
                TaskAction::Start {} | TaskAction::Submit { .. }
            )
        {
            return Ok(r#"{"type":"offline"}"#.into());
        }
        static START: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _guard = START.lock().await;
        let current = read().await?;
        if let Some(key) = &current
            && current != previous
            && let Some(response) = self.exchange(key).await.map_err(TurnError::Agent)?
        {
            return Ok(response);
        }
        if recover && previous != current {
            return Ok(r#"{"type":"offline"}"#.into());
        }
        let mut reservation: Option<LaunchReservation> = None;
        let mut _script = None;
        let deadline = tokio::time::Instant::now() + STARTUP_TIMEOUT;
        while tokio::time::Instant::now() < deadline {
            let ready = read().await?;
            if recover && ready.is_none() {
                return Ok(r#"{"type":"offline"}"#.into());
            }
            if let Some(key) = ready
                && current.as_ref() != Some(&key)
                && let Some(response) = self.exchange(&key).await.map_err(TurnError::Agent)?
            {
                return Ok(response);
            }
            if reservation.is_none() {
                let profile = self.profile.to_owned();
                reservation = background(move || {
                    reserve_launch(&profile).map_err(|_| ChatError::ChatUnavailable)
                })
                .await?;
                if reservation.is_some() && read().await? == current {
                    self.check_workspace()?;
                    _script = kipivo_agent::start_service(self.profile.to_owned(), recover)
                        .await
                        .map_err(TurnError::Agent)?;
                }
            }
            sleep(Duration::from_millis(75)).await;
        }
        Err(TurnError::Agent(AgentError::ProcessStartFailed))
    }
}

pub(super) async fn request(
    chat: &Chat,
    owner: String,
    mut action: TaskAction,
) -> Result<String, TurnError> {
    authorize(chat, &owner, &mut action)?;
    let profile = chat.profile.as_deref().ok_or(ChatError::ChatUnavailable)?;
    let request = Request {
        chat,
        profile,
        owner: &owner,
        action: &action,
    };
    let response = timeout(STARTUP_TIMEOUT + EXCHANGE_TIMEOUT, request.send())
        .await
        .map_err(|_| TurnError::Agent(AgentError::ProcessTimeout))??;
    if chat.workspace()? != owner {
        return Err(ChatError::AccessRequired.into());
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::session::project_key;
    use serde_json::{Value, json};

    const ID: &str = "4a8d9559-71be-4c68-9141-53e0150ed7e6";

    fn submit(project: String) -> TaskAction {
        TaskAction::Submit {
            id: ID.into(),
            project,
            provider: ID.into(),
            title: "Later".into(),
            goal: "Synthetic task".into(),
            due_at: Some(7_000_000_000_000.0),
        }
    }

    #[tokio::test]
    async fn tasks_require_the_current_owner_and_selected_project() {
        let chat = Chat::default();
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().canonicalize().unwrap();
        let project = project_key(&path);
        chat.select_folder(chat.begin_selection().unwrap(), path.clone())
            .await
            .unwrap();
        let mut action = submit(path.to_string_lossy().into_owned());
        assert_eq!(
            authorize(&chat, "guest", &mut action),
            Err(ChatError::FolderOpenFailed)
        );
        let mut action = submit(project.clone());
        authorize(&chat, "guest", &mut action).unwrap();
        assert!(
            matches!(&action, TaskAction::Submit { project, .. } if Path::new(project) == path)
        );
        let waiting = Request {
            chat: &chat,
            profile: folder.path(),
            owner: "guest",
            action: &action,
        };
        waiting.check_workspace().unwrap();
        chat.reset(true).unwrap();
        assert_eq!(waiting.check_workspace(), Err(ChatError::FolderOpenFailed));
        assert!(
            authorize(
                &chat,
                "guest",
                &mut TaskAction::Retry {
                    id: ID.into(),
                    attempt: 0
                }
            )
            .is_err()
        );
        assert!(
            authorize(
                &chat,
                "guest",
                &mut TaskAction::Sync {
                    cursor: Some("broken".into())
                }
            )
            .is_err()
        );
        assert!(
            serde_json::from_value::<TaskAction>(json!({"type":"start","bin":"other"})).is_err()
        );
        let account = "a".repeat(64);
        chat.switch_workspace(account.clone()).await.unwrap();
        assert_eq!(waiting.check_workspace(), Err(ChatError::AccessRequired));
        assert_eq!(
            authorize(&chat, "guest", &mut TaskAction::Start {}),
            Err(ChatError::AccessRequired)
        );
        assert_eq!(
            authorize(&chat, &account, &mut submit(project)),
            Err(ChatError::FolderOpenFailed)
        );
        chat.switch_workspace("temporary".into()).await.unwrap();
        assert!(authorize(&chat, "temporary", &mut TaskAction::Start {}).is_err());
    }

    // Exercise the real service with either the embedded or the development runtime.
    #[tokio::test]
    async fn embedded_service_survives_a_window_and_never_exposes_the_profile() {
        if option_env!("KIPIVO_SERVICE_BUNDLE").is_none()
            && option_env!("KIPIVO_DEV_RUNTIME").is_none()
        {
            return;
        }
        use std::{fs, io::Write};
        let home = tempfile::tempdir().unwrap();
        let profile = home.path().join(".kipivo-dev");
        fs::create_dir(&profile).unwrap();
        let mut options = fs::OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let data = json!([{"id":ID,"name":"Local","model":"sample","baseUrl":"http://127.0.0.1:1/v1","contextWindow":32768}]);
        options
            .create_new(true)
            .write(true)
            .open(profile.join("providers.json"))
            .unwrap()
            .write_all(data.to_string().as_bytes())
            .unwrap();
        let project = home.path().join("example");
        fs::create_dir(&project).unwrap();
        let path = project.canonicalize().unwrap();
        let first = Chat::new(Some(profile.clone()));
        first
            .select_folder(first.begin_selection().unwrap(), path.clone())
            .await
            .unwrap();
        let guest = || "guest".to_owned();
        let submitted = request(&first, guest(), submit(project_key(&path))).await;
        drop(first);
        let marker = profile.join("tasks-v1/endpoint");
        let next = Chat::new(Some(profile));
        let snapshot = request(&next, guest(), TaskAction::Sync { cursor: None }).await;
        let account = "b".repeat(64);
        next.switch_workspace(account.clone()).await.unwrap();
        let separate = request(&next, account, TaskAction::Sync { cursor: None }).await;
        next.switch_workspace(guest()).await.unwrap();
        let cancel = request(
            &next,
            guest(),
            TaskAction::Cancel {
                id: ID.into(),
                attempt: 1,
            },
        )
        .await;
        let stopped = request(&next, guest(), TaskAction::Stop {}).await;
        let decode = |reply: Result<String, TurnError>| {
            serde_json::from_str::<Value>(&reply.unwrap()).unwrap()
        };
        assert_eq!(decode(submitted), json!({"type":"ok"}));
        let result = decode(snapshot);
        assert_eq!(result["tasks"][0]["status"], "queued");
        assert_eq!(result["tasks"][0]["project"], "example");
        assert!(result["tasks"][0].get("goal").is_none());
        assert_eq!(decode(separate)["tasks"], json!([]));
        assert_eq!(decode(cancel), json!({"type":"ok"}));
        assert_eq!(decode(stopped), json!({"type":"ok"}));

        // A stop can arrive after the process has died but before the next sync.
        options
            .open(&marker)
            .unwrap()
            .write_all(&[b'a'; 64])
            .unwrap();
        assert_eq!(
            decode(request(&next, guest(), TaskAction::Stop {}).await),
            json!({"type":"ok"})
        );
        assert!(!marker.exists());
        assert_eq!(
            decode(request(&next, guest(), TaskAction::Sync { cursor: None }).await),
            json!({"type":"offline"})
        );
    }

    #[test]
    fn launch_reservations_are_exclusive_and_recover_after_expiry() {
        use std::time::{Duration, SystemTime};
        let profile = tempfile::tempdir().unwrap();
        let marker = profile.path().join("tasks-v1/starting");
        let first = reserve_launch(profile.path()).unwrap();
        assert!(first.is_some());
        assert!(reserve_launch(profile.path()).unwrap().is_none());
        drop(first);
        assert!(!marker.exists());

        let stale = reserve_launch(profile.path()).unwrap().unwrap();
        let file = std::fs::OpenOptions::new()
            .write(true)
            .open(&marker)
            .unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(31))
            .unwrap();
        std::mem::forget(stale);
        assert!(reserve_launch(profile.path()).unwrap().is_none());
        assert!(!marker.exists());
        let fresh = reserve_launch(profile.path()).unwrap();
        assert!(fresh.is_some());
        assert!(marker.is_file());
    }
}
