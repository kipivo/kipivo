use anyhow::{Context, Result};
use clap::{Args, Subcommand};
use kipivo_runner::{Home, UserSession, api_url};
use serde_json::json;

use crate::{
    api,
    output::{Output, field},
    rpc::{Rpc, unauthorized},
};

#[derive(Subcommand)]
pub enum AuthAction {
    /// Authorize a user session through the browser.
    Login {
        #[arg(long, env = "KIPIVO_API_URL")]
        api_url: Option<String>,
        /// Print the browser address and code without opening it.
        #[arg(long)]
        no_open: bool,
    },
    /// Revoke the user session and remove its local credentials.
    Logout,
    /// Check the current user session.
    Status,
}

#[derive(Args)]
pub struct LogoutArgs {
    /// Log out both the runner and the user session (the default).
    #[arg(long, conflicts_with_all = ["runner_only", "user_only"])]
    all: bool,
    #[arg(long, conflicts_with = "user_only")]
    runner_only: bool,
    #[arg(long)]
    user_only: bool,
}

impl AuthAction {
    pub async fn run(self, home: &Home, output: Output) -> Result<()> {
        match self {
            Self::Login { api_url, no_open } => {
                let _lock = home.user_session_lock()?;
                let previous = home.user_session().ok().flatten();
                let api = api_url
                    .or_else(|| previous.as_ref().map(|session| session.api_url.clone()))
                    .or_else(|| {
                        home.credentials()
                            .ok()
                            .flatten()
                            .map(|credentials| credentials.api_url)
                    })
                    .unwrap_or_else(|| "http://127.0.0.1:3000".into());
                let session = api::login_user(&api, no_open).await?;
                if let Err(error) = home.save_user_session(&session) {
                    let _ = revoke_user(&session).await;
                    return Err(error);
                }
                if let Some(previous) = previous
                    && previous.access_token != session.access_token
                    && revoke_user(&previous).await.is_err()
                {
                    eprintln!(
                        "Could not revoke the previous session. You can revoke it in Account Security."
                    );
                }
                output.show(
                    &json!({"apiUrl": session.api_url, "authenticated": true}),
                    || {
                        println!("CLI session authorized with {}", session.api_url);
                    },
                )
            }
            Self::Logout => {
                let revoked = logout_user(home).await?;
                output.show(&json!({"loggedOut": true, "revoked": revoked}), || {
                    println!("CLI user session removed.");
                })
            }
            Self::Status => status(home, output).await,
        }
    }
}

async fn status(home: &Home, output: Output) -> Result<()> {
    let Some(session) = home.user_session()? else {
        return output.show(&json!({"authenticated": false}), || {
            println!("No CLI user session. Run kipivo auth login.");
        });
    };
    let rpc = Rpc::new(&session)?;
    let sessions = match rpc.sessions().await {
        Err(error) if unauthorized(&error) => {
            return output.show(
                &json!({"authenticated": false, "reason": "expired_or_revoked"}),
                || {
                    println!("CLI user session expired or revoked. Run kipivo auth login.");
                },
            );
        }
        result => result?,
    };
    let current = sessions
        .iter()
        .find(|entry| entry["current"] == true)
        .context("current session unavailable")?;
    let expires = field(current, "expiresAt");
    output.show(&json!({
        "authenticated": true, "apiUrl": rpc.origin.as_str(), "expiresAt": expires, "defaultWorkspaceId": session.workspace_id,
    }), || {
        println!("CLI session at {} (expires {expires})", rpc.origin);
        if let Some(workspace) = session.workspace_id {
            println!("Default workspace {workspace}");
        }
    })
}

async fn revoke_user(session: &UserSession) -> Result<()> {
    let rpc = Rpc::new(session)?;
    let sessions = match rpc.sessions().await {
        Err(error) if unauthorized(&error) => return Ok(()),
        result => result?,
    };
    if let Some(current) = sessions.into_iter().find(|entry| entry["current"] == true) {
        let id = field(&current, "id");
        anyhow::ensure!(kipivo_runner::wire::valid_id(id), "invalid session ID");
        rpc.call("account/revokeSession", json!({"sessionId": id}))
            .await?;
    }
    Ok(())
}

async fn logout_user(home: &Home) -> Result<bool> {
    let _lock = home.user_session_lock()?;
    let revoked = match home.user_session() {
        Ok(Some(session)) => revoke_user(&session).await.is_ok(),
        Ok(None) => true,
        Err(_) => false,
    };
    home.remove_user_session()?;
    if !revoked {
        eprintln!("Could not verify user session revocation. Check Account Security.");
    }
    Ok(revoked)
}

async fn logout_runner(home: &Home) -> Result<bool> {
    let _daemon = home.stopped_daemon()?;
    let revoked = match home.credentials() {
        Ok(Some(credentials)) => {
            let revoke = async {
                let endpoint = api_url(&credentials.api_url)?.join("/api/runner/logout")?;
                let response = api::client()?
                    .post(endpoint)
                    .bearer_auth(credentials.runner_token)
                    .send()
                    .await?;
                anyhow::Ok(response.status().is_success() || response.status().as_u16() == 401)
            };
            revoke.await.unwrap_or(false)
        }
        Ok(None) => true,
        Err(_) => false,
    };
    home.remove_credentials()?;
    if !revoked {
        eprintln!("Could not verify runner token revocation. Check the runner settings in Kipivo.");
    }
    Ok(revoked)
}

impl LogoutArgs {
    pub async fn run(self, home: &Home, output: Output) -> Result<()> {
        let runner = if self.user_only {
            None
        } else {
            Some(logout_runner(home).await?)
        };
        let user = if self.runner_only {
            None
        } else {
            Some(logout_user(home).await?)
        };
        output.show(
            &json!({"runnerRevoked": runner, "userRevoked": user}),
            || {
                if runner.is_some() {
                    println!("Runner enrollment removed.");
                }
                if user.is_some() {
                    println!("CLI user session removed.");
                }
            },
        )
    }
}
