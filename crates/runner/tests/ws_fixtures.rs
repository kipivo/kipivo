use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

// Test-only wire mirror. M2 will round-trip these same fixtures with the runner's protocol types.
#[derive(Serialize, Deserialize)]
#[serde(tag = "direction", content = "message", rename_all = "snake_case")]
enum Fixture {
    Runner(RunnerMessage),
    Server(ServerMessage),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Progress {
    run_id: String,
    last_acked_seq: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Capabilities {
    executors: Vec<String>,
    max_concurrency: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    seq: u32,
    kind: String,
    payload: Value,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Welcome {
    Accepted(WelcomeAccepted),
    Incompatible(WelcomeIncompatible),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct WelcomeAccepted {
    ok: bool,
    protocol_version: u32,
    resume: Vec<Progress>,
    cleanup_run_ids: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct WelcomeIncompatible {
    ok: bool,
    protocol_version: u32,
    error_code: String,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum RunnerMessage {
    #[serde(rename = "hello")]
    Hello {
        protocol_version: u32,
        runner_version: String,
        capabilities: Capabilities,
        active_runs: Vec<Progress>,
    },
    #[serde(rename = "run.accepted")]
    Accepted {
        run_id: String,
        branch: String,
        base_sha: String,
    },
    #[serde(rename = "events")]
    Events { run_id: String, events: Vec<Event> },
    #[serde(rename = "artifact")]
    Artifact {
        run_id: String,
        kind: String,
        content: String,
        truncated: bool,
    },
    #[serde(rename = "run.finished")]
    Finished {
        run_id: String,
        outcome: String,
        head_sha: Option<String>,
        summary: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        error_code: Option<String>,
    },
    #[serde(rename = "run.cancelled")]
    Cancelled { run_id: String },
    #[serde(rename = "merge.succeeded")]
    Merged { run_id: String, merged_sha: String },
    #[serde(rename = "merge.conflict")]
    Conflict { run_id: String, error_code: String },
    #[serde(rename = "ping")]
    Ping,
    #[serde(rename = "pong")]
    Pong,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum ServerMessage {
    #[serde(rename = "welcome")]
    Welcome(Welcome),
    #[serde(rename = "run.start")]
    Start {
        run_id: String,
        project_id: String,
        prompt: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        feedback: Option<String>,
        executor: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        base_ref: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        parent_head_sha: Option<String>,
    },
    #[serde(rename = "run.cancel")]
    Cancel { run_id: String },
    #[serde(rename = "run.merge")]
    Merge { run_id: String, head_sha: String },
    #[serde(rename = "ack")]
    Ack { run_id: String, seq: u32 },
    #[serde(rename = "ping")]
    Ping,
    #[serde(rename = "pong")]
    Pong,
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
