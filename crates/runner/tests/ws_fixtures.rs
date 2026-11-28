use kipivo_runner::wire::{RunnerMessage, ServerMessage};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize)]
#[serde(tag = "direction", content = "message", rename_all = "snake_case")]
enum Fixture {
    Runner(RunnerMessage),
    Server(ServerMessage),
}

const FIXTURES: &str = include_str!("../../../packages/protocol/fixtures/ws-messages.json");

#[test]
fn round_trip_runner_and_server_messages() {
    let original: Value = serde_json::from_str(FIXTURES).unwrap();
    let parsed: BTreeMap<String, Fixture> = serde_json::from_value(original.clone()).unwrap();
    assert_eq!(serde_json::to_value(parsed).unwrap(), original);
}

#[test]
fn start_rejects_undeclared_fields() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    for field in ["command", "env", "path", "local_path"] {
        let mut message = fixtures["start"]["message"].clone();
        message[field] = Value::String("not a wire field".into());
        assert!(serde_json::from_value::<ServerMessage>(message).is_err());
    }
}

#[test]
fn rejects_invalid_server_message_values() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    for (fixture, field, invalid) in [
        ("start", "project_id", serde_json::json!("../outside")),
        ("start", "prompt", serde_json::json!("  ")),
        ("start", "feedback", Value::Null),
        ("start", "parent_head_sha", serde_json::json!("--all")),
        ("merge", "head_sha", serde_json::json!("refs/heads/main")),
        ("ack", "seq", serde_json::json!(2_147_483_648u32)),
        ("welcome", "ok", serde_json::json!(false)),
        ("welcome", "protocol_version", serde_json::json!(2)),
    ] {
        let mut message = fixtures[fixture]["message"].clone();
        message[field] = invalid;
        assert!(
            serde_json::from_value::<ServerMessage>(message).is_err(),
            "{fixture}.{field}"
        );
    }
}
