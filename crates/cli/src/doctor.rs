use anyhow::Result;
use kipivo_runner::{Home, Redactor, RepositoryHealth};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    env::consts::{ARCH, OS},
    io::{self, Write},
    time::{Duration, Instant},
};
use tokio::task::JoinSet;
use url::Url;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "UPPERCASE")]
enum Status {
    Pass,
    Warn,
    Fail,
}

impl Status {
    fn label(self) -> &'static str {
        match self {
            Self::Pass => "PASS",
            Self::Warn => "WARN",
            Self::Fail => "FAIL",
        }
    }
}

#[derive(Serialize)]
struct Check {
    name: &'static str,
    status: Status,
    summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<Value>,
}

fn check(name: &'static str, status: Status, summary: impl Into<String>) -> Check {
    Check {
        name,
        status,
        summary: summary.into(),
        details: None,
    }
}

impl Check {
    fn with_details(mut self, details: Value) -> Self {
        self.details = Some(details);
        self
    }
}

#[derive(Serialize)]
struct Report {
    version: &'static str,
    os: &'static str,
    arch: &'static str,
    checks: Vec<Check>,
}

pub(super) async fn run(home: &Home, json_output: bool) -> Result<()> {
    let report = inspect(home).await;
    let mut out = io::stdout().lock();
    if json_output {
        serde_json::to_writer_pretty(&mut out, &report)?;
        writeln!(out)?;
    } else {
        writeln!(
            out,
            "Kipivo {} ({} {})",
            report.version, report.os, report.arch
        )?;
        for check in report.checks {
            writeln!(
                out,
                "[{}] {}  {}",
                check.status.label(),
                check.name,
                check.summary
            )?;
        }
    }
    Ok(())
}

async fn inspect(home: &Home) -> Report {
    let (credentials, mut origin, mut redactor) = credentials(home);
    let user_session = match home.user_session() {
        Ok(Some(session)) => {
            origin = origin.or_else(|| kipivo_runner::api_url(&session.api_url).ok());
            redactor = redactor.with_token(session.access_token);
            check(
                "user_session",
                Status::Pass,
                "Private CLI user session stored",
            )
        }
        Ok(None) => check("user_session", Status::Warn, "No CLI user session stored"),
        Err(_) => check(
            "user_session",
            Status::Fail,
            "CLI user session is invalid or unreadable",
        ),
    };
    let daemon = match home.daemon_running() {
        Ok(true) => check("daemon", Status::Pass, "Daemon is running"),
        Ok(false) => check(
            "daemon",
            Status::Warn,
            "Daemon is stopped. Run kipivo daemon.",
        ),
        Err(_) => check("daemon", Status::Fail, "Could not inspect the daemon lock"),
    };
    let (git, control_plane, repositories, executors) = tokio::join!(
        git(&redactor),
        health(origin),
        repositories(home, &redactor),
        executors(&redactor),
    );
    let credentials = Check {
        summary: redactor.text(&credentials.summary).into_owned(),
        details: credentials.details.map(|mut details| {
            if let Some(url) = details["api_url"].as_str() {
                details["api_url"] = json!(redactor.text(url));
            }
            details
        }),
        ..credentials
    };
    let mut checks = vec![git, credentials, user_session, daemon, control_plane];
    checks.extend(repositories);
    checks.extend(executors);
    Report {
        version: env!("CARGO_PKG_VERSION"),
        os: OS,
        arch: ARCH,
        checks,
    }
}

async fn git(redactor: &Redactor) -> Check {
    match kipivo_runner::git_version().await {
        Some(version) => {
            let safe = redactor.text(&version);
            check("git", Status::Pass, format!("Git {safe}")).with_details(json!({"version": safe}))
        }
        None => check(
            "git",
            Status::Fail,
            "Git version unavailable. Check that Git is installed and on PATH.",
        ),
    }
}

fn credentials(home: &Home) -> (Check, Option<Url>, Redactor) {
    let base = match home.credentials_mode() {
        Ok(None) => check(
            "credentials",
            Status::Warn,
            "Enrollment file missing. Run kipivo login.",
        ),
        Ok(Some(mode)) if mode != 0o600 => check(
            "credentials",
            Status::Fail,
            format!("Permissions are {mode:04o}. Set credentials permissions to 0600."),
        )
        .with_details(json!({"mode": format!("{mode:04o}")})),
        Err(_) => check(
            "credentials",
            Status::Fail,
            "Enrollment file is unreadable or is not a regular file",
        ),
        Ok(Some(_)) => {
            if let Ok(Some((credentials, runner_id))) = home.credentials_and_runner()
                && !credentials.runner_token.trim().is_empty()
            {
                let redactor = Redactor::new(credentials.runner_token);
                let origin = kipivo_runner::api_url(&credentials.api_url).ok();
                let id = runner_id
                    .filter(|id| redactor.text(id) == id.as_str())
                    .and_then(|id| id.get(28..).map(|suffix| format!("…{suffix}")));
                let url = origin.as_ref().map(|url| redactor.text(url.as_str()));
                let mut summary = String::from("Permissions 0600");
                if let Some(url) = &url {
                    summary.push_str(&format!(" · {url}"));
                } else {
                    summary.push_str(" · invalid control plane origin");
                }
                if let Some(id) = &id {
                    summary.push_str(&format!(" · runner {id}"));
                } else {
                    summary.push_str(" · runner ID unavailable in this enrollment");
                }
                let status = if origin.is_some() {
                    Status::Pass
                } else {
                    Status::Fail
                };
                let check = check("credentials", status, summary).with_details(json!({
                    "mode": "0600", "api_url": url, "runner_id": id
                }));
                return (check, origin, redactor);
            }
            check(
                "credentials",
                Status::Fail,
                "Enrollment file is invalid. Run kipivo login.",
            )
            .with_details(json!({"mode": "0600"}))
        }
    };
    (base, None, Redactor::default())
}

async fn health(origin: Option<Url>) -> Check {
    let Some(endpoint) = origin.and_then(|url| url.join("/healthz").ok()) else {
        return check(
            "control_plane",
            Status::Warn,
            "Health check unavailable without a valid control plane origin",
        );
    };
    let started = Instant::now();
    let result = async {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()?
            .get(endpoint)
            .send()
            .await
    }
    .await;
    let elapsed = started.elapsed().as_millis();
    match result {
        Ok(response) => {
            let status = response.status();
            check(
                "control_plane",
                if status.is_success() {
                    Status::Pass
                } else {
                    Status::Fail
                },
                format!(
                    "GET /healthz returned HTTP {} in {elapsed} ms",
                    status.as_u16()
                ),
            )
            .with_details(json!({"http_status": status.as_u16(), "latency_ms": elapsed}))
        }
        Err(error) => {
            let reason = if error.is_timeout() {
                "Request timed out"
            } else {
                "Could not connect"
            };
            check(
                "control_plane",
                Status::Fail,
                format!("{reason} after {elapsed} ms"),
            )
            .with_details(json!({"latency_ms": elapsed}))
        }
    }
}

async fn repositories(home: &Home, redactor: &Redactor) -> Vec<Check> {
    let Ok(bindings) = home.bindings() else {
        return vec![check(
            "repositories",
            Status::Fail,
            "Could not read the local binding configuration",
        )];
    };
    if bindings.is_empty() {
        return vec![check(
            "repositories",
            Status::Warn,
            "No linked repositories. Run kipivo link in a repository.",
        )];
    }
    let mut results = Vec::with_capacity(bindings.len());
    let mut entries = bindings.into_iter().enumerate();
    loop {
        let mut batch = JoinSet::new();
        for (index, (id, binding)) in entries.by_ref().take(8) {
            batch.spawn(async move {
                let result = tokio::time::timeout(
                    Duration::from_secs(3),
                    kipivo_runner::inspect_binding(&binding),
                )
                .await;
                (index, id, result)
            });
        }
        if batch.is_empty() {
            break;
        }
        while let Some(result) = batch.join_next().await {
            let Ok((index, id, result)) = result else {
                results.push((
                    usize::MAX,
                    check(
                        "repositories",
                        Status::Fail,
                        "Repository check could not run",
                    ),
                ));
                continue;
            };
            let (status, message) = match result {
                Ok(RepositoryHealth::Verified) => (Status::Pass, "Git origin matches the binding"),
                Ok(RepositoryHealth::PathUnavailable) => {
                    (Status::Fail, "Local directory is unavailable")
                }
                Ok(RepositoryHealth::InvalidRepository) => {
                    (Status::Fail, "Local directory is not a Git repository root")
                }
                Ok(RepositoryHealth::MissingOrigin) => (Status::Fail, "Git origin is unavailable"),
                Ok(RepositoryHealth::OriginMismatch) => {
                    (Status::Fail, "Git origin differs from the binding")
                }
                Err(_) => (Status::Fail, "Repository check timed out"),
            };
            let project_id = (id.len() == 36
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() || byte == b'-'))
            .then(|| redactor.text(&id));
            let label = project_id
                .as_deref()
                .map(str::to_owned)
                .unwrap_or_else(|| (index + 1).to_string());
            let check = check("repository", status, format!("{label} · {message}"))
                .with_details(json!({"project_id": project_id}));
            results.push((index, check));
        }
    }
    results.sort_by_key(|(index, _)| *index);
    results.into_iter().map(|(_, check)| check).collect()
}

async fn executors(redactor: &Redactor) -> Vec<Check> {
    kipivo_runner::probe_executors()
        .await
        .into_iter()
        .map(|probe| {
            let version = probe.version.as_deref().map(|value| redactor.text(value));
            let detail = if probe.available {
                version
                    .as_deref()
                    .unwrap_or("Available, version unavailable")
            } else {
                "Missing or incompatible"
            };
            check(
                "executor",
                if probe.available {
                    Status::Pass
                } else {
                    Status::Warn
                },
                format!("{} ({}) · {detail}", probe.program, probe.kind),
            )
            .with_details(json!({
                "program": probe.program, "kind": probe.kind, "version": version,
            }))
        })
        .collect()
}
