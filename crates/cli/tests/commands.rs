#[path = "commands/bots.rs"]
mod bots;
#[path = "commands/local.rs"]
mod local;
mod support;

use kipivo_runner::{Credentials, Home, UserSession};
use serde_json::{Value, json};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    sync::atomic::{AtomicUsize, Ordering},
};
use support::*;

fn fixture_run(status: &str) -> Value {
    json!({"id": RUN, "workspaceId": WORKSPACE, "projectId": PROJECT, "status": status,
        "botId": null, "headSha": SHA, "executor": "mock", "summary": "fixture"})
}

#[test]
fn authenticates_and_revokes_user_and_runner_credentials_independently() {
    let mock = Mock::start(|request, origin| match request.path.as_str() {
        "/api/auth/device/code" => {
            assert_eq!(request.body, json!({"client_id": "kipivo-cli-user"}));
            Response::json(json!({
                "verification_uri": format!("{origin}/device"), "device_code": "private-device-code",
                "user_code": "ABCD-1234", "interval": 1, "expires_in": 10,
            }))
        }
        "/api/auth/device/token" => {
            assert_eq!(request.body["client_id"], "kipivo-cli-user");
            assert_eq!(request.body["device_code"], "private-device-code");
            assert!(request.authorization.is_empty());
            Response::json(json!({"access_token": USER_TOKEN}))
        }
        "/rpc/account/listSessions" => Response::rpc(json!([
            {"id": SESSION, "current": true, "expiresAt": "2030-01-01T00:00:00.000Z"}
        ])),
        "/rpc/account/revokeSession" => {
            assert_eq!(request.body["json"]["sessionId"], SESSION);
            Response::rpc(json!({}))
        }
        "/healthz" => Response::json(json!({"ok": true})),
        "/api/runner/logout" => Response::json(json!({})),
        _ => panic!("unexpected request {}", request.path),
    });
    let home = tempfile::tempdir().unwrap();
    let state = Home::new(home.path().into()).unwrap();
    state
        .save_credentials(&Credentials {
            api_url: mock.url.clone(),
            runner_token: RUNNER_TOKEN.into(),
        })
        .unwrap();
    assert!(!run(home.path(), &["workspaces", "list"]).status.success());
    assert!(
        !run(home.path(), &["login", "--api-url", "https://example.test"])
            .status
            .success()
    );
    assert!(
        !run(
            home.path(),
            &["auth", "login", "--api-url", "https://example.test"]
        )
        .status
        .success()
    );
    let output = run(home.path(), &["auth", "login", "--no-open", "--json"]);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("ABCD-1234"));
    assert!(!stderr.contains("private-device-code"));
    assert_eq!(value(output)["authenticated"], true);
    let file = home.path().join("user-session.json");
    assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(
        value(run(home.path(), &["auth", "status", "--json"]))["authenticated"],
        true
    );
    let logs = home.path().join("logs");
    fs::create_dir(&logs).unwrap();
    fs::set_permissions(&logs, fs::Permissions::from_mode(0o700)).unwrap();
    let logfile = logs.join("daemon.log");
    fs::write(
        &logfile,
        format!("token-value {USER_TOKEN}\ntoken-value {RUNNER_TOKEN}\n"),
    )
    .unwrap();
    fs::set_permissions(&logfile, fs::Permissions::from_mode(0o600)).unwrap();
    let bin = home.path().join("bin");
    fs::create_dir(&bin).unwrap();
    let git = bin.join("git");
    fs::write(
        &git,
        format!("#!/bin/sh\nprintf 'git version fixture {USER_TOKEN}\\n'\n"),
    )
    .unwrap();
    fs::set_permissions(&git, fs::Permissions::from_mode(0o700)).unwrap();
    let doctor = command(home.path())
        .env("PATH", &bin)
        .args(["doctor", "--json"])
        .output()
        .unwrap();
    let logs = run(home.path(), &["logs", "--lines", "10"]);
    for result in [doctor, logs] {
        let errors = String::from_utf8_lossy(&result.stderr);
        assert!(!errors.contains(USER_TOKEN) && !errors.contains(RUNNER_TOKEN));
        let text = success(result);
        assert!(!text.contains(USER_TOKEN) && !text.contains(RUNNER_TOKEN));
    }

    let daemon = state.stopped_daemon().unwrap();
    assert!(
        !run(home.path(), &["logout", "--runner-only"])
            .status
            .success()
    );
    assert!(value(run(home.path(), &["auth", "logout", "--json"]))["revoked"] == true);
    assert!(!file.exists());
    assert!(state.credentials().unwrap().is_some());
    drop(daemon);
    assert_eq!(
        value(run(home.path(), &["logout", "--runner-only", "--json"]))["runnerRevoked"],
        true
    );
    assert!(state.credentials().unwrap().is_none());

    let requests = mock.requests.lock().unwrap();
    for request in &*requests {
        if request.path.starts_with("/rpc/") {
            assert_eq!(request.authorization, format!("Bearer {USER_TOKEN}"));
        }
        if request.path == "/api/runner/logout" {
            assert_eq!(request.authorization, format!("Bearer {RUNNER_TOKEN}"));
        }
    }
}

#[test]
fn dispatches_watches_and_reviews_with_the_user_session() {
    let statuses = AtomicUsize::new(0);
    let sse_connects = AtomicUsize::new(0);
    let mock = Mock::start(move |request, _| {
        assert_eq!(request.authorization, format!("Bearer {USER_TOKEN}"));
        let input = &request.body["json"];
        match request.path.as_str() {
            "/rpc/workspaces/list" => Response::rpc(json!([
                {"id": WORKSPACE, "name": "Personal", "role": "owner", "isPersonal": true}
            ])),
            "/rpc/runs/dispatch" => {
                assert_eq!(input["workspaceId"], WORKSPACE);
                assert_eq!(input["projectId"], PROJECT);
                assert_eq!(input["executor"], "mock");
                assert_eq!(input["flowMode"], "wait_for_go");
                assert_eq!(input["requiredLabels"], json!(["desktop"]));
                Response::rpc(fixture_run("queued"))
            }
            "/rpc/runs/listWorkspace" => {
                assert_eq!(input["status"], "awaiting_review");
                assert_eq!(input["limit"], 2);
                Response::rpc(json!([fixture_run("awaiting_review")]))
            }
            "/rpc/runs/get" => {
                let count = statuses.fetch_add(1, Ordering::Relaxed);
                let status = if count == 0 || sse_connects.load(Ordering::Relaxed) == 0 {
                    "running"
                } else {
                    "awaiting_review"
                };
                Response::rpc(fixture_run(status))
            }
            path if path.starts_with("/sse?topic=run") => {
                sse_connects.fetch_add(1, Ordering::Relaxed);
                Response::sse(format!(
                    ": connected\n\nevent: invalidate\ndata: run:{RUN}\n\n"
                ))
            }
            "/rpc/listEvents" => {
                assert_eq!(input["runId"], RUN);
                if input["afterSeq"] == 0 {
                    Response::rpc(json!([{"seq": 1, "kind": "check.completed",
                        "payload": {"name": "fixture", "status": "passed"}}]))
                } else {
                    assert_eq!(input["afterSeq"], 1);
                    Response::rpc(json!([]))
                }
            }
            "/rpc/runs/listArtifacts" => Response::rpc(json!([
                {"kind":"diff", "truncated":true, "content":"diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n"},
                {"kind":"checks","truncated":false,"content":"[{\"name\":\"fixture\",\"status\":\"passed\"}]"},
            ])),
            "/rpc/approvals/listRun" => Response::rpc(json!([])),
            "/rpc/runs/approve" => {
                assert_eq!(input["headSha"], SHA);
                assert_eq!(input["deliveryMode"], "keep_branch");
                assert_eq!(input["confirmTruncated"], true);
                Response::rpc(fixture_run("completed"))
            }
            "/rpc/runs/reject" => {
                assert_eq!(input["feedback"], "please add tests");
                Response::rpc(fixture_run("queued"))
            }
            "/rpc/runs/cancel" => Response::rpc(fixture_run("cancelled")),
            "/rpc/runs/retry" => Response::rpc(fixture_run("queued")),
            _ => panic!("unexpected request {}", request.path),
        }
    });
    let temp = tempfile::tempdir().unwrap();
    let state = Home::new(temp.path().join("home")).unwrap();
    let repo = temp.path().join("repo");
    support::repo(&repo);
    state
        .bind(
            PROJECT.into(),
            kipivo_runner::Binding {
                kind: kipivo_runner::ProjectKind::Git,
                local_path: repo.canonicalize().unwrap(),
                default_branch: "main".into(),
                repo_url: "https://example.invalid/project.git".into(),
            },
        )
        .unwrap();
    state
        .save_user_session(&UserSession {
            api_url: mock.url.clone(),
            access_token: USER_TOKEN.into(),
            workspace_id: None,
        })
        .unwrap();

    let _ = value(run(
        state.path(),
        &["workspaces", "use", WORKSPACE, "--json"],
    ));
    let list = value(run(state.path(), &["--json", "workspaces", "list"]));
    assert_eq!(list[0]["default"], true);
    let output = command(state.path())
        .current_dir(&repo)
        .args([
            "run",
            "a fixture",
            "--executor",
            "mock",
            "--flow",
            "wait_for_go",
            "--workspace",
            WORKSPACE,
            "--label",
            "desktop",
            "--watch",
            "--json",
        ])
        .output()
        .unwrap();
    let watch = success(output);
    let events = watch
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(
        events.iter().filter(|item| item["type"] == "event").count(),
        1
    );
    assert!(
        events
            .iter()
            .any(|item| item["run"]["status"] == "awaiting_review")
    );
    assert!(
        events
            .iter()
            .any(|item| item["checks"][0]["status"] == "passed")
    );

    let list = value(run(
        state.path(),
        &[
            "runs",
            "list",
            "--status",
            "awaiting_review",
            "--limit",
            "2",
            "--json",
        ],
    ));
    assert_eq!(list[0]["id"], RUN);
    assert_eq!(
        value(run(state.path(), &["runs", "show", RUN, "--json"]))["checks"][0]["name"],
        "fixture"
    );
    assert_eq!(
        value(run(state.path(), &["runs", "checks", RUN, "--json"]))[0]["status"],
        "passed"
    );
    let patch = run(state.path(), &["runs", "diff", RUN]);
    assert!(String::from_utf8_lossy(&patch.stderr).contains("truncated"));
    let plain = success(patch);
    assert!(plain.contains("+new"));
    assert!(!plain.contains('\x1b'));
    let stats = value(run(
        state.path(),
        &["runs", "diff", RUN, "--stat", "--json"],
    ));
    assert_eq!(stats["stat"][0]["insertions"], 1);
    assert_eq!(stats["stat"][0]["deletions"], 1);
    test_pty(state.path());

    let guarded = run(state.path(), &["runs", "approve", RUN]);
    assert!(!guarded.status.success());
    assert!(String::from_utf8_lossy(&guarded.stderr).contains("--confirm-truncated"));
    assert!(
        !mock
            .requests
            .lock()
            .unwrap()
            .iter()
            .any(|request| request.path == "/rpc/runs/approve")
    );
    assert_eq!(
        value(run(
            state.path(),
            &[
                "runs",
                "approve",
                RUN,
                "--keep-branch",
                "--confirm-truncated",
                "--head-sha",
                SHA,
                "--json"
            ]
        ))["status"],
        "completed"
    );

    for (args, expected) in [
        (
            &["runs", "reject", RUN, "-m", "please add tests", "--json"][..],
            "queued",
        ),
        (&["runs", "cancel", RUN, "--json"][..], "cancelled"),
        (&["runs", "retry", RUN, "--json"][..], "queued"),
    ] {
        assert_eq!(value(run(state.path(), args))["status"], expected);
    }
}

fn test_pty(home: &std::path::Path) {
    let mut script = std::process::Command::new("/usr/bin/script");
    script
        .env("KIPIVO_HOME", home)
        .env_remove("NO_COLOR")
        .env_remove("KIPIVO_WORKSPACE_ID");
    if cfg!(target_os = "macos") {
        script.args([
            "-q",
            "/dev/null",
            env!("CARGO_BIN_EXE_kipivo"),
            "runs",
            "diff",
            RUN,
        ]);
    } else {
        let binary = env!("CARGO_BIN_EXE_kipivo").replace('\'', "'\"'\"'");
        script.args(["-qec", &format!("'{binary}' runs diff {RUN}"), "/dev/null"]);
    }
    let output = script.stdin(std::process::Stdio::null()).output().unwrap();
    assert!(success(output).contains("\x1b[32m+new"));
}
