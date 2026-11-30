use kipivo_runner::wire::{MergeStrategy, RunnerMessage, ServerMessage};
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

#[test]
fn cleanup_opt_in_is_optional_for_legacy_hello() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    let mut hello = fixtures["hello"]["message"].clone();
    assert_eq!(hello["capabilities"]["cleanup_push"], true);
    hello["capabilities"]
        .as_object_mut()
        .unwrap()
        .remove("cleanup_push");
    let message: RunnerMessage = serde_json::from_value(hello.clone()).unwrap();
    assert_eq!(serde_json::to_value(message).unwrap(), hello);
    for invalid in [Value::Bool(false), Value::Null] {
        hello["capabilities"]["cleanup_push"] = invalid;
        assert!(serde_json::from_value::<RunnerMessage>(hello.clone()).is_err());
    }
}

#[test]
fn cleanup_is_a_strict_uuid_only_command() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    let cleanup = fixtures["cleanup"]["message"].clone();
    assert!(matches!(
        serde_json::from_value::<ServerMessage>(cleanup.clone()).unwrap(),
        ServerMessage::Cleanup { .. }
    ));
    let mut extra = cleanup.clone();
    extra["path"] = serde_json::json!("/tmp");
    assert!(serde_json::from_value::<ServerMessage>(extra).is_err());
    let mut invalid = cleanup;
    invalid["run_id"] = serde_json::json!("../outside");
    assert!(serde_json::from_value::<ServerMessage>(invalid).is_err());
}

#[test]
fn approval_decision_accepts_only_matching_wire_shape() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    let decision = fixtures["approvalDecision"]["message"].clone();
    assert!(matches!(
        serde_json::from_value::<ServerMessage>(decision.clone()).unwrap(),
        ServerMessage::ApprovalDecision { .. }
    ));
    for (field, value) in [
        ("request_id", serde_json::json!("invalid")),
        ("decision", serde_json::json!("allow_once")),
        ("command", serde_json::json!("extra payload")),
        ("path", serde_json::json!("/tmp")),
    ] {
        let mut invalid = decision.clone();
        invalid[field] = value;
        assert!(
            serde_json::from_value::<ServerMessage>(invalid).is_err(),
            "{field}"
        );
    }
}

#[test]
fn approval_negotiation_is_opt_in_only() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    for invalid in [Value::Bool(false), Value::Null] {
        let mut hello = fixtures["approvalHello"]["message"].clone();
        let mut welcome = fixtures["approvalWelcome"]["message"].clone();
        hello["capabilities"]["approval_requests"] = invalid.clone();
        welcome["approval_requests"] = invalid;
        assert!(serde_json::from_value::<RunnerMessage>(hello).is_err());
        assert!(serde_json::from_value::<ServerMessage>(welcome).is_err());
    }
}

#[test]
fn checkpoint_negotiation_is_opt_in_only() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    let mut hello = fixtures["checkpointHello"]["message"].clone();
    let capabilities = hello["capabilities"].as_object_mut().unwrap();
    assert_eq!(capabilities.remove("checkpoints"), Some(Value::Bool(true)));
    let legacy: RunnerMessage = serde_json::from_value(hello.clone()).unwrap();
    assert_eq!(serde_json::to_value(legacy).unwrap(), hello);
    for invalid in [Value::Bool(false), Value::Null] {
        hello["capabilities"]["checkpoints"] = invalid;
        assert!(serde_json::from_value::<RunnerMessage>(hello.clone()).is_err());
    }
}

#[test]
fn checkpoint_restore_command_is_a_strict_id_and_sha() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    let command = fixtures["restoreCheckpoint"]["message"].clone();
    for field in [
        "command",
        "env",
        "local_path",
        "path",
        "credential",
        "runner_token",
    ] {
        let mut invalid = command.clone();
        invalid[field] = serde_json::json!("not allowed");
        assert!(serde_json::from_value::<ServerMessage>(invalid).is_err());
    }
    let mut invalid = command;
    invalid["target_sha"] = serde_json::json!("refs/heads/main");
    assert!(serde_json::from_value::<ServerMessage>(invalid).is_err());

    let mut result = fixtures["checkpointRestored"]["message"].clone();
    result["branch"] = serde_json::json!("main");
    assert!(serde_json::from_value::<RunnerMessage>(result).is_err());
}

#[test]
fn merge_strategy_is_optional_and_only_accepts_protocol_values() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    let legacy = fixtures["merge"]["message"].clone();
    let ServerMessage::Merge { strategy, .. } = serde_json::from_value(legacy.clone()).unwrap()
    else {
        panic!("expected run.merge");
    };
    assert_eq!(strategy, None);
    assert_eq!(strategy.unwrap_or_default(), MergeStrategy::Squash);
    for (value, strategy) in [
        ("squash", MergeStrategy::Squash),
        ("rebase", MergeStrategy::Rebase),
        ("merge", MergeStrategy::Merge),
    ] {
        let mut message = legacy.clone();
        message["strategy"] = serde_json::json!(value);
        assert!(matches!(
            serde_json::from_value::<ServerMessage>(message).unwrap(),
            ServerMessage::Merge { strategy: Some(actual), .. } if actual == strategy
        ));
    }
    for invalid in [serde_json::json!("--abort"), Value::Null] {
        let mut message = legacy.clone();
        message["strategy"] = invalid;
        assert!(serde_json::from_value::<ServerMessage>(message).is_err());
    }

    let mut hello = fixtures["mergeStrategyHello"]["message"].clone();
    for invalid in [Value::Bool(false), Value::Null] {
        hello["capabilities"]["merge_strategies"] = invalid;
        assert!(serde_json::from_value::<RunnerMessage>(hello.clone()).is_err());
    }
}

#[test]
fn run_evidence_accepts_only_declared_timing_fields_and_runner_artifacts() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    let success = fixtures["finishedWithTimings"]["message"].clone();
    for invalid in [
        serde_json::json!({"worktreeMs": -1}),
        serde_json::json!({"executorMs": 2_147_483_648u64}),
        serde_json::json!({"queuedMs": 4}),
        serde_json::json!({"checks": [{"name": "test", "durationMs": 5, "ok": true, "path": "/tmp"}]}),
        serde_json::json!({"checks": null}),
        Value::Null,
    ] {
        let mut message = success.clone();
        message["timings"] = invalid;
        assert!(serde_json::from_value::<RunnerMessage>(message).is_err());
    }

    let mut hello = fixtures["evidenceHello"]["message"].clone();
    hello["capabilities"]["run_evidence"] = Value::Bool(false);
    assert!(serde_json::from_value::<RunnerMessage>(hello).is_err());

    let mut message = fixtures["visualPreview"]["message"].clone();
    message["kind"] = serde_json::json!("ai_review");
    assert!(serde_json::from_value::<RunnerMessage>(message).is_err());
}

#[test]
fn account_profile_capability_and_dispatch_refuse_path_values() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    for invalid in ["/Users/example", "../custom", "account/key", ""] {
        let mut start = fixtures["profileStart"]["message"].clone();
        start["profile"] = serde_json::json!(invalid);
        assert!(serde_json::from_value::<ServerMessage>(start).is_err());
        let mut hello = fixtures["profileHello"]["message"].clone();
        hello["capabilities"]["executor_profiles"]["mock"] = serde_json::json!([invalid]);
        assert!(serde_json::from_value::<RunnerMessage>(hello).is_err());
    }
}

#[test]
fn runner_labels_are_optional_and_bounded() {
    let fixtures: Value = serde_json::from_str(FIXTURES).unwrap();
    let labeled = &fixtures["labeledHello"]["message"];
    let parsed: RunnerMessage = serde_json::from_value(labeled.clone()).unwrap();
    assert_eq!(serde_json::to_value(parsed).unwrap(), *labeled);
    for invalid in [
        serde_json::json!(null),
        serde_json::json!(["../gpu"]),
        serde_json::json!(["GPU"]),
        serde_json::json!(["_gpu"]),
        serde_json::json!(["a".repeat(49)]),
        serde_json::json!(vec!["gpu"; 33]),
    ] {
        let mut message = labeled.clone();
        message["capabilities"]["labels"] = invalid;
        assert!(serde_json::from_value::<RunnerMessage>(message).is_err());
    }
}
