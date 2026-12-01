use anyhow::{Context, Result, ensure};
use clap::Subcommand;
use kipivo_runner::{
    Home, RepositoryHealth, UserSession, inspect_binding, repository_root, wire::valid_id,
};
use serde_json::{Value, json};

use crate::{
    output::{Output, cell, field},
    rpc::Rpc,
};

#[derive(Subcommand)]
pub enum Workspaces {
    /// List accessible workspaces.
    List,
    /// Set the default workspace for this user session.
    Use { workspace_id: String },
}

pub struct Control {
    pub rpc: Rpc,
    pub session: UserSession,
    pub workspace: Option<String>,
    pub output: Output,
}

impl Control {
    pub fn load(home: &Home, workspace: Option<String>, output: Output) -> Result<Self> {
        let (rpc, session) = Rpc::load(home)?;
        if let Some(id) = &workspace {
            ensure!(valid_id(id), "invalid workspace ID");
        }
        Ok(Self {
            rpc,
            session,
            workspace,
            output,
        })
    }

    pub async fn workspace(&self, home: &Home, project: Option<&str>) -> Result<String> {
        if let Some(workspace) = &self.workspace {
            return Ok(workspace.clone());
        }
        if let Some(project) = project {
            return self.project_workspace(home, project).await;
        }
        if let Some(project) = linked_project(home).await? {
            return self.project_workspace(home, &project).await;
        }
        if let Some(workspace) = &self.session.workspace_id {
            return Ok(workspace.clone());
        }
        let accessible = self.list().await?;
        let default = accessible
            .iter()
            .find(|item| item["isPersonal"] == true)
            .or_else(|| accessible.first().filter(|_| accessible.len() == 1))
            .context("select a workspace with kipivo workspaces use or --workspace")?;
        Ok(field(default, "id").into())
    }

    pub(crate) async fn project_workspace(&self, home: &Home, project: &str) -> Result<String> {
        ensure!(valid_id(project), "invalid project ID");
        if let Some(id) = home.project_workspace(project)? {
            return Ok(id);
        }
        let project = self
            .rpc
            .call("projects/get", json!({ "projectId": project }))
            .await?;
        let workspace = field(&project, "workspaceId");
        ensure!(valid_id(workspace), "project workspace unavailable");
        Ok(workspace.into())
    }

    pub fn require_scope(&self, value: &Value) -> Result<()> {
        if let Some(workspace) = &self.workspace {
            ensure!(
                value["workspaceId"].as_str() == Some(workspace),
                "resource is outside the selected workspace"
            );
        }
        Ok(())
    }

    async fn list(&self) -> Result<Vec<Value>> {
        self.rpc.list("workspaces/list", json!({})).await
    }
}

pub async fn linked_project(home: &Home) -> Result<Option<String>> {
    let Ok(root) = repository_root(&std::env::current_dir()?).await else {
        return Ok(None);
    };
    let mut bindings = home
        .bindings()?
        .into_iter()
        .filter(|(_, binding)| binding.local_path == root);
    let Some((id, binding)) = bindings.next() else {
        return Ok(None);
    };
    ensure!(
        bindings.next().is_none(),
        "repository has multiple bindings; pass --project or --workspace"
    );
    Ok((inspect_binding(&binding).await == RepositoryHealth::Verified).then_some(id))
}

impl Workspaces {
    pub async fn run(self, home: &Home, workspace: Option<String>, output: Output) -> Result<()> {
        match self {
            Self::List => {
                let control = Control::load(home, workspace, output)?;
                let mut items = control.list().await?;
                for item in &mut items {
                    let id = item["id"].as_str();
                    let default = id.is_some() && id == control.session.workspace_id.as_deref();
                    let selected = id.is_some() && id == control.workspace.as_deref();
                    item["default"] = json!(default);
                    item["selected"] = json!(selected);
                }
                output.show(&items, || {
                    if items.is_empty() {
                        println!("No workspaces available.");
                    }
                    for item in &items {
                        let marker = if item["selected"] == true {
                            " [selected]"
                        } else if item["default"] == true {
                            " [default]"
                        } else {
                            ""
                        };
                        println!(
                            "{}  {}  {}{marker}",
                            cell(item, "id"),
                            cell(item, "name"),
                            cell(item, "role")
                        );
                    }
                })
            }
            Self::Use { workspace_id } => {
                ensure!(valid_id(&workspace_id), "invalid workspace ID");
                let _lock = home.user_session_lock()?;
                let mut control = Control::load(home, workspace, output)?;
                let accessible = control.list().await?;
                ensure!(
                    accessible.iter().any(|item| item["id"] == workspace_id),
                    "workspace is not accessible"
                );
                control.session.workspace_id = Some(workspace_id.clone());
                home.save_user_session(&control.session)?;
                output.show(&json!({"defaultWorkspaceId": workspace_id}), || {
                    println!("Default workspace set to {workspace_id}");
                })
            }
        }
    }
}
