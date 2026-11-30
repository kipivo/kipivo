use super::*;

#[tokio::test]
async fn disabled_and_noninteractive_hooks_return_without_requesting_credentials() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let home = Home::new(temp.path().join("kipivo"))?;
    assert!(
        relay_hook(&home, TerminalAgent::Codex, false, None)
            .await
            .is_none()
    );
    for args in [["claude", "-p"], ["claude", "--print"], ["codex", "exec"]] {
        assert!(!interactive_args(&args));
    }
    assert!(interactive_args(&["codex"]));
    Ok(())
}

#[tokio::test]
async fn connection_refused_is_unambiguous_and_does_not_wait_the_lease() -> Result<()> {
    let port = std::net::TcpListener::bind("127.0.0.1:0")?;
    let endpoint = port.local_addr()?;
    drop(port);
    let relay = Relay {
        origin: format!("http://{endpoint}").parse()?,
        client: reqwest::Client::builder()
            .timeout(Duration::from_millis(650))
            .build()?,
        token: "kr_fixture".into(),
    };
    let now = std::time::Instant::now();
    let error = relay.send("", &json!({})).await.unwrap_err();
    assert!(error.is_connect());
    assert!(now.elapsed() < Duration::from_secs(2));
    Ok(())
}

#[test]
fn native_question_uses_only_approved_fields() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let home = Home::new(temp.path().join("kipivo"))?;
    let request = json!({"interactive":true, "request_id": uuid::Uuid::now_v7().to_string(),
    "kind":"agent_question", "tool_name":"AskUserQuestion", "questions":[{
      "id":"target", "prompt":"Which test?\npassword=example", "multiSelect":true,
      "options":[{"id":"smoke","label":"Smoke","tool_output":"STDOUT_SENTINEL"}]
    }]});
    let result = super::request(
        &home,
        TerminalAgent::Claude,
        &request,
        42,
        true,
        "kr_fixture",
    )
    .unwrap()
    .to_string();
    assert!(result.contains("Which test?"));
    assert!(result.contains("[redacted]"));
    assert!(!result.contains("password") && !result.contains("STDOUT_SENTINEL"));
    assert!(
        super::request(
            &home,
            TerminalAgent::Claude,
            &request,
            42,
            false,
            "kr_fixture"
        )
        .is_none()
    );
    Ok(())
}

#[test]
fn wire_request_discards_tool_output_paths_and_credentials() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let home = Home::new(temp.path().into())?;
    let payload = request(
        &home,
        TerminalAgent::Codex,
        &json!({
          "hook_event_name":"PermissionRequest", "tool_name":"Bash",
          "cwd":"/some/path", "tool_input":{"command":"echo sensitive-command", "token":"secret"},
          "tool_response":"STDOUT_SENTINEL", "runner_token":"RUNNER_SENTINEL"
        }),
        42,
        false,
        "kr_fixture",
    )
    .unwrap()
    .to_string();
    for private in [
        "STDOUT_SENTINEL",
        "RUNNER_SENTINEL",
        "command",
        "secret",
        "/some/path",
    ] {
        assert!(
            !payload.contains(private)
                || private == "command" && !payload.contains("sensitive-command")
        );
    }
    Ok(())
}
