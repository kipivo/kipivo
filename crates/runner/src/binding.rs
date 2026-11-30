use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;

use crate::{Binding, Credentials, Home, Repository, api_url};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkedProject {
    id: String,
    workspace_id: String,
    repo_url: String,
    default_branch: String,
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

    let local_path = repo
        .path
        .to_str()
        .context("repository path must be UTF-8")?;
    let endpoint = api_url(&credentials.api_url)?.join("/rpc/binding/link")?;
    let response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()?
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
        project.repo_url == repo.repo_url,
        "API returned a different repository"
    );
    ensure!(
        workspace_id.is_none_or(|workspace_id| workspace_id == project.workspace_id),
        "API returned a different workspace"
    );
    home.bind(
        project.id.clone(),
        Binding {
            local_path: repo.path,
            repo_url: project.repo_url,
            default_branch: project.default_branch,
        },
    )?;
    Ok(project.id)
}
