use super::*;

#[test]
fn lists_and_decides_approvals_and_watches_the_right_bot_turn() {
    let terminal = AtomicUsize::new(0);
    let mock = Mock::start(move |request, _| {
        assert_eq!(request.authorization, format!("Bearer {USER_TOKEN}"));
        let input = &request.body["json"];
        let bot = json!({"id": BOT,"name":"Fixture Bot","runtimeMode":"cloud_pi","workspaceId":WORKSPACE});
        let approval = json!({"id": APPROVAL, "kind": "shell_command", "workspaceId": WORKSPACE,
            "status": "pending", "payload": {"target": {"kind": "command", "value": "printf fixture"},
              "patchTruncated": true, "acceptsNote": true}});
        match request.path.as_str() {
            "/rpc/approvals/listWorkspace" => {
                assert_eq!(input["workspaceId"], WORKSPACE);
                assert_eq!(input["pending"], true);
                Response::rpc(json!([approval]))
            }
            "/rpc/approvals/get" => {
                if input["approvalId"] == SESSION {
                    Response::rpc(
                        json!({"id": SESSION, "workspaceId": WORKSPACE, "kind": "plan_review", "status": "pending"}),
                    )
                } else {
                    Response::rpc(approval)
                }
            }
            "/rpc/approvals/decide" => {
                if input["decision"] == "approve" {
                    assert_eq!(input["addAllow"], true);
                    assert_eq!(input["confirmTruncated"], true);
                } else {
                    assert_eq!(input["addBlock"], true);
                    assert_eq!(input["note"], "deny");
                }
                Response::rpc(
                    json!({"id": APPROVAL, "status": if input["decision"] == "approve" { "approved" } else { "rejected" }}),
                )
            }
            "/rpc/bots/list" => Response::rpc(json!([bot])),
            "/rpc/bots/get" => Response::rpc(bot),
            "/rpc/messages/list" => {
                Response::rpc(json!([{"id": SESSION, "content": "a recent message"}]))
            }
            "/rpc/messages/send" => {
                assert_eq!(input["botId"], BOT);
                assert_eq!(input["content"], "hello");
                Response::rpc(
                    json!({"message": {"id": SESSION,"cloudTurnStatus": "queued"},"runId":null}),
                )
            }
            path if path.starts_with("/sse?topic=workspace") => {
                Response::json(json!({})).with_status("503 Service Unavailable")
            }
            "/rpc/messages/turn" => {
                assert_eq!(input["messageId"], SESSION);
                let count = terminal.fetch_add(1, Ordering::Relaxed);
                if count == 0 {
                    Response::rpc(json!({"status": "running","reply":{"content":"hello"}}))
                } else {
                    Response::rpc(json!({"status": "complete","reply":{"content":"hello world"}}))
                }
            }
            _ => panic!("unexpected request {}", request.path),
        }
    });
    let temp = tempfile::tempdir().unwrap();
    let home = Home::new(temp.path().into()).unwrap();
    home.save_user_session(&UserSession {
        api_url: mock.url.clone(),
        access_token: USER_TOKEN.into(),
        workspace_id: Some(WORKSPACE.into()),
    })
    .unwrap();

    assert_eq!(
        value(run(
            home.path(),
            &["approvals", "list", "--pending", "--json"]
        ))[0]["id"],
        APPROVAL
    );
    assert_eq!(
        value(run(home.path(), &["approvals", "show", APPROVAL, "--json"]))["kind"],
        "shell_command"
    );
    assert!(
        !run(home.path(), &["approvals", "approve", APPROVAL])
            .status
            .success()
    );
    let interaction = run(home.path(), &["approvals", "approve", SESSION]);
    assert!(!interaction.status.success());
    assert!(String::from_utf8_lossy(&interaction.stderr).contains("interactive"));
    assert!(
        !mock
            .requests
            .lock()
            .unwrap()
            .iter()
            .any(|request| request.path == "/rpc/approvals/decide")
    );
    assert_eq!(
        value(run(
            home.path(),
            &[
                "approvals",
                "approve",
                APPROVAL,
                "--allow",
                "--confirm-truncated",
                "--json"
            ]
        ))["status"],
        "approved"
    );
    assert_eq!(
        value(run(
            home.path(),
            &[
                "approvals",
                "reject",
                APPROVAL,
                "-m",
                "deny",
                "--block",
                "--json"
            ]
        ))["status"],
        "rejected"
    );
    assert_eq!(
        value(run(home.path(), &["bots", "list", "--json"]))[0]["id"],
        BOT
    );
    assert_eq!(
        value(run(home.path(), &["bots", "show", BOT, "--json"]))["messages"][0]["content"],
        "a recent message"
    );
    let watched = success(run(
        home.path(),
        &["bots", "send", "fixture bot", "hello", "--watch", "--json"],
    ));
    let events = watched
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(events[0]["type"], "message");
    assert_eq!(events[1]["turn"]["status"], "running");
    assert_eq!(events[2]["turn"]["reply"]["content"], "hello world");
}
