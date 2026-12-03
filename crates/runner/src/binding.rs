use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use crate::{
    Binding, Credentials, DirectoryTarget, Home, ProjectKind, Repository, api_url,
    inspect_directory, inspect_repository, repository_root, wire::valid_id,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkedProject {
    id: String,
    workspace_id: String,
    #[serde(default)]
    kind: ProjectKind,
    repo_url: Option<String>,
    default_branch: Option<String>,
}

pub enum LinkTarget {
    Git(Repository),
    Directory(DirectoryTarget),
}

pub async fn inspect_target(path: &Path) -> Result<LinkTarget> {
    let canonical = path.canonicalize().context("path does not exist")?;
    ensure!(canonical.is_dir(), "path is not a directory");
    if let Ok(repo) = inspect_repository(&canonical).await
        && repo.path == canonical
    {
        return Ok(LinkTarget::Git(repo));
    }
    Ok(LinkTarget::Directory(inspect_directory(&canonical)?))
}

pub async fn link_target(
    home: &Home,
    credentials: &Credentials,
    target: LinkTarget,
    workspace_id: Option<&str>,
) -> Result<String> {
    match target {
        LinkTarget::Git(repo) => link_repository(home, credentials, repo, workspace_id).await,
        LinkTarget::Directory(dir) => link_directory(home, credentials, dir, workspace_id).await,
    }
}

pub async fn link_repository(
    home: &Home,
    credentials: &Credentials,
    repo: Repository,
    workspace_id: Option<&str>,
) -> Result<String> {
    #[derive(Deserialize)]
    struct Linked {
        project: LinkedProject,
    }
    #[derive(Deserialize)]
    struct Envelope {
        json: Linked,
    }

    let mut edit = home.bindings_edit()?;
    let local_path = repo
        .path
        .to_str()
        .context("repository path must be UTF-8")?;
    let endpoint = api_url(&credentials.api_url)?.join("/rpc/binding/link")?;
    let response = runner_http()?
        .post(endpoint)
        .bearer_auth(&credentials.runner_token)
        .json(&json!({"json": {
            "repoUrl": repo.repo_url, "defaultBranch": repo.default_branch, "localPath": local_path,
        }}))
        .send()
        .await?;
    ensure!(
        response.status().is_success(),
        "binding.link failed ({})",
        response.status()
    );
    let project = response
        .json::<Envelope>()
        .await
        .context("invalid binding.link response")?
        .json
        .project;
    ensure!(
        project.kind == ProjectKind::Git,
        "API returned a non-Git project"
    );
    let repo_url = project
        .repo_url
        .context("API did not return a repository URL")?;
    let default_branch = project
        .default_branch
        .context("API did not return a default branch")?;
    ensure!(
        repo_url == repo.repo_url,
        "API returned a different repository"
    );
    ensure!(
        workspace_id.is_none_or(|workspace_id| workspace_id == project.workspace_id),
        "API returned a different workspace"
    );
    edit.bind(
        project.id.clone(),
        Binding {
            kind: ProjectKind::Git,
            local_path: repo.path,
            repo_url,
            default_branch,
        },
        Some(project.workspace_id),
    )?;
    Ok(project.id)
}

pub async fn link_directory(
    home: &Home,
    credentials: &Credentials,
    directory: DirectoryTarget,
    workspace_id: Option<&str>,
) -> Result<String> {
    #[derive(Deserialize)]
    struct Linked {
        project: LinkedProject,
    }
    #[derive(Deserialize)]
    struct Envelope {
        json: Linked,
    }

    let mut edit = home.bindings_edit()?;
    let local_path = directory
        .path
        .to_str()
        .context("directory path must be UTF-8")?;
    let endpoint = api_url(&credentials.api_url)?.join("/rpc/binding/link")?;
    let response = runner_http()?
        .post(endpoint)
        .bearer_auth(&credentials.runner_token)
        .json(&json!({"json": {
            "kind": "directory",
            "name": directory.name,
            "localPath": local_path,
        }}))
        .send()
        .await?;
    ensure!(
        response.status().is_success(),
        "binding.link failed ({})",
        response.status()
    );
    let project = response
        .json::<Envelope>()
        .await
        .context("invalid binding.link response")?
        .json
        .project;
    ensure!(
        project.kind == ProjectKind::Directory,
        "API returned a non-directory project"
    );
    ensure!(
        workspace_id.is_none_or(|workspace_id| workspace_id == project.workspace_id),
        "API returned a different workspace"
    );
    edit.bind(
        project.id.clone(),
        Binding {
            kind: ProjectKind::Directory,
            local_path: directory.path,
            repo_url: String::new(),
            default_branch: String::new(),
        },
        Some(project.workspace_id),
    )?;
    Ok(project.id)
}

fn runner_http() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()?)
}

pub enum UnlinkTarget {
    Project(String),
    Path(PathBuf),
    All,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlinkReport {
    pub unlinked: Vec<String>,
    pub failures: Vec<UnlinkFailure>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlinkFailure {
    pub project_id: String,
    pub reason: String,
}

pub async fn unlink_repositories(
    home: &Home,
    target: UnlinkTarget,
    local_only: bool,
) -> Result<UnlinkReport> {
    let _daemon = home.stopped_daemon()?;
    let mut edit = home.bindings_edit()?;
    let projects = match target {
        UnlinkTarget::All => edit.projects().keys().cloned().collect(),
        UnlinkTarget::Project(id) => {
            ensure!(valid_id(&id), "invalid project ID");
            ensure!(
                edit.projects().contains_key(&id),
                "project is not linked locally"
            );
            vec![id]
        }
        UnlinkTarget::Path(path) => {
            let path = path.canonicalize().unwrap_or(path);
            let root = repository_root(&path).await.unwrap_or(path);
            let matches = edit
                .projects()
                .iter()
                .filter(|(_, binding)| {
                    binding.local_path == root
                        || binding
                            .local_path
                            .canonicalize()
                            .is_ok_and(|path| path == root)
                })
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>();
            ensure!(!matches.is_empty(), "repository is not linked locally");
            ensure!(
                matches.len() == 1,
                "repository has multiple bindings; specify a project ID"
            );
            matches
        }
    };
    let mut report = UnlinkReport::default();
    if projects.is_empty() {
        return Ok(report);
    }
    let credentials = if local_only {
        None
    } else {
        Some(
            home.credentials()?
                .context("run kipivo login or use --local-only")?,
        )
    };
    let request = credentials
        .as_ref()
        .map(|credentials| {
            let endpoint = api_url(&credentials.api_url)?.join("/rpc/binding/unlink")?;
            anyhow::Ok((runner_http()?, endpoint, credentials))
        })
        .transpose()?;
    for project in projects {
        if let Some((client, endpoint, credentials)) = &request {
            let response = client
                .post(endpoint.clone())
                .bearer_auth(&credentials.runner_token)
                .json(&json!({"json": {"projectId": project}}))
                .send()
                .await;
            let reason = match response.map(|response| response.status().as_u16()) {
                Ok(200..=299) => None,
                Ok(409) => Some("run in progress or awaiting review".into()),
                Ok(status) => Some(format!("control plane refused unlink (HTTP {status})")),
                Err(_) => Some("control plane unavailable; retry or use --local-only".into()),
            };
            if let Some(reason) = reason {
                report.failures.push(UnlinkFailure {
                    project_id: project,
                    reason,
                });
                continue;
            }
        }
        if edit.unbind(&project).is_ok() {
            report.unlinked.push(project);
        } else {
            report.failures.push(UnlinkFailure {
                project_id: project,
                reason: "could not save local bindings; retry unlink".into(),
            });
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn local_only_unlink_preserves_other_bindings_and_serializes_with_daemon() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let home = Home::new(temp.path().into())?;
        let first = "01912345-aaaa-7abc-8abc-012345678901";
        let second = "01912345-bbbb-7abc-8abc-012345678902";
        for (project, path) in [(first, "/missing/one"), (second, "/missing/two")] {
            home.bind(
                project.to_owned(),
                Binding {
                    kind: ProjectKind::Git,
                    local_path: path.into(),
                    default_branch: "main".into(),
                    repo_url: "https://example.invalid/project.git".into(),
                },
            )?;
        }
        let locked = home.stopped_daemon()?;
        assert!(
            unlink_repositories(&home, UnlinkTarget::All, true)
                .await
                .is_err()
        );
        drop(locked);
        assert_eq!(
            unlink_repositories(&home, UnlinkTarget::Path("/missing/one".into()), true)
                .await?
                .unlinked,
            vec![first],
        );
        assert_eq!(
            home.bindings()?.into_keys().collect::<Vec<_>>(),
            vec![second]
        );
        assert_eq!(
            unlink_repositories(&home, UnlinkTarget::All, true)
                .await?
                .unlinked,
            vec![second]
        );
        assert!(home.bindings()?.is_empty());
        Ok(())
    }
}
