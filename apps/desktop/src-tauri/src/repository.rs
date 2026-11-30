use kipivo_runner::{
    Credentials, Home, api_url, inspect_repository, link_repository, wire::valid_id,
};
use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::{Mutex, oneshot};

use crate::auth::DesktopAuth;

// The length of the public tokenPrefix field returned by runners.list.
const TOKEN_PREFIX_LENGTH: usize = 12;

#[derive(Default)]
pub struct LinkDialog(Mutex<()>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkError {
    Failed,
    SignInRequired,
    RunnerUnavailable,
    WorkspaceMismatch,
    InvalidRepository,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceRunner {
    id: String,
    token_prefix: Option<String>,
    kind: String,
}

impl WorkspaceRunner {
    fn matches(&self, credentials: &Credentials, runner_id: Option<&str>) -> bool {
        self.kind == "local"
            && runner_id.is_none_or(|id| id == self.id)
            && credentials
                .runner_token
                .get(..TOKEN_PREFIX_LENGTH)
                .is_some_and(|prefix| Some(prefix) == self.token_prefix.as_deref())
    }
}

#[tauri::command]
pub async fn desktop_bind_local_repository(
    window: WebviewWindow,
    auth: State<'_, DesktopAuth>,
    dialog: State<'_, LinkDialog>,
    workspace_id: String,
    title: String,
) -> Result<Option<String>, LinkError> {
    if window.label() != "main" || !valid_id(&workspace_id) {
        return Err(LinkError::Failed);
    }
    let _dialog = dialog.0.try_lock().map_err(|_| LinkError::Failed)?;
    let user_token = auth
        .token()
        .map_err(|_| LinkError::SignInRequired)?
        .ok_or(LinkError::SignInRequired)?;
    let (send, receive) = oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .pick_folder(move |folder| {
            let _ = send.send(folder);
        });
    let Some(folder) = receive.await.map_err(|_| LinkError::Failed)? else {
        return Ok(None);
    };
    if auth
        .token()
        .map_err(|_| LinkError::SignInRequired)?
        .as_deref()
        != Some(&user_token)
    {
        return Err(LinkError::SignInRequired);
    }
    let path = folder
        .into_path()
        .and_then(|path| path.canonicalize().map_err(Into::into))
        .map_err(|_| LinkError::InvalidRepository)?;
    let repo = inspect_repository(&path)
        .await
        .map_err(|_| LinkError::InvalidRepository)?;
    if repo.path != path {
        return Err(LinkError::InvalidRepository);
    }

    let home = Home::discover().map_err(|_| LinkError::RunnerUnavailable)?;
    let (credentials, runner_id) = home
        .credentials_and_runner()
        .map_err(|_| LinkError::RunnerUnavailable)?
        .ok_or(LinkError::RunnerUnavailable)?;
    if api_url(&credentials.api_url).map_err(|_| LinkError::RunnerUnavailable)? != auth.origin {
        return Err(LinkError::WorkspaceMismatch);
    }
    #[derive(Deserialize)]
    struct Runners {
        json: Vec<WorkspaceRunner>,
    }
    let endpoint = auth
        .origin
        .join("/rpc/runners/list")
        .map_err(|_| LinkError::Failed)?;
    let response = auth
        .http
        .post(endpoint)
        .bearer_auth(user_token)
        .json(&serde_json::json!({ "json": { "workspaceId": workspace_id } }))
        .send()
        .await
        .map_err(|_| LinkError::Failed)?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(LinkError::SignInRequired);
    }
    let runners = response
        .error_for_status()
        .map_err(|_| LinkError::Failed)?
        .json::<Runners>()
        .await
        .map_err(|_| LinkError::Failed)?;
    if !runners
        .json
        .iter()
        .any(|runner| runner.matches(&credentials, runner_id.as_deref()))
    {
        return Err(LinkError::WorkspaceMismatch);
    }
    link_repository(&home, &credentials, repo, Some(&workspace_id))
        .await
        .map(Some)
        .map_err(|_| LinkError::Failed)
}

#[tauri::command]
pub async fn desktop_open_worktree(
    window: WebviewWindow,
    auth: State<'_, DesktopAuth>,
    project_id: String,
    run_id: String,
    branch: Option<String>,
) -> Result<(), LinkError> {
    if window.label() != "main" {
        return Err(LinkError::Failed);
    }
    if auth
        .token()
        .map_err(|_| LinkError::SignInRequired)?
        .is_none()
    {
        return Err(LinkError::SignInRequired);
    }
    let home = Home::discover().map_err(|_| LinkError::RunnerUnavailable)?;
    let creds = home
        .credentials()
        .map_err(|_| LinkError::RunnerUnavailable)?
        .ok_or(LinkError::RunnerUnavailable)?;
    if api_url(&creds.api_url).map_err(|_| LinkError::Failed)? != auth.origin {
        return Err(LinkError::WorkspaceMismatch);
    }
    let path = kipivo_runner::local_run_worktree(&home, &project_id, &run_id, branch.as_deref())
        .await
        .map_err(|_| LinkError::InvalidRepository)?;
    let (program, args) = editor(std::env::var("KIPIVO_DESKTOP_EDITOR").ok().as_deref())?;
    let mut child = std::process::Command::new(program)
        .args(args)
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|_| LinkError::Failed)?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn editor(name: Option<&str>) -> Result<(&'static str, &'static [&'static str]), LinkError> {
    if cfg!(target_os = "macos") {
        return match name {
            None | Some("files") => Ok(("/usr/bin/open", &["--"])),
            Some("cursor") => Ok(("/usr/bin/open", &["-a", "Cursor", "--"])),
            Some("code") => Ok(("/usr/bin/open", &["-a", "Visual Studio Code", "--"])),
            Some("zed") => Ok(("/usr/bin/open", &["-a", "Zed", "--"])),
            Some("terminal") => Ok(("/usr/bin/open", &["-a", "Terminal", "--"])),
            _ => Err(LinkError::Failed),
        };
    }
    match name {
        None | Some("files") => Ok(("xdg-open", &[])),
        Some("cursor") => Ok(("cursor", &["--"])),
        Some("code") => Ok(("code", &["--"])),
        Some("zed") => Ok(("zed", &["--"])),
        Some("terminal") => Ok(("gnome-terminal", &["--working-directory"])),
        _ => Err(LinkError::Failed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_worktree_launcher_uses_only_local_editor_choices() {
        assert!(editor(None).is_ok());
        assert!(editor(Some("code")).is_ok());
        assert!(editor(Some("/tmp/foreign-program")).is_err());
        assert!(editor(Some("terminal --help")).is_err());
    }

    #[test]
    fn binding_requires_the_current_local_runner_in_the_workspaces_list() {
        let credentials = Credentials {
            api_url: "http://localhost".into(),
            runner_token: "kr_fixture12_fake_value".into(),
        };
        let mut runner = WorkspaceRunner {
            id: "registered".into(),
            token_prefix: Some("kr_fixture12".into()),
            kind: "local".into(),
        };
        assert!(runner.matches(&credentials, Some("registered")));
        assert!(runner.matches(&credentials, None));
        assert!(!runner.matches(&credentials, Some("different")));
        runner.kind = "sandbox".into();
        assert!(!runner.matches(&credentials, None));
        runner.kind = "local".into();
        runner.token_prefix = Some("kr_other1234".into());
        assert!(!runner.matches(&credentials, None));
        runner.token_prefix = None;
        assert!(!runner.matches(&credentials, None));
    }
}
