//! Explicit local operator commands. A preview is entirely offline. A probe
//! never accepts a project path or a script supplied by the caller.
use super::{Snapshot, docker};
use kipivo_wire::BotEnvironment;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicBool;

const USAGE: &str = "Usage: kipivod sandbox check|probe <local|container|remote>, prepare <container|remote> --confirm, or preview --root <directory> [--paths]";

fn preview(path: &str, paths: bool) -> Result<Value, String> {
    let root = Path::new(path);
    if root.is_symlink() || path.is_empty() {
        return Err("Preview requires a directory, not a symlink".into());
    }
    let root = root
        .canonicalize()
        .map_err(|_| "Cannot open preview directory")?;
    Snapshot::capture(&root, false)
        .map(|snapshot| snapshot.preview(paths))
        .map_err(|e| e.to_string())
}

fn probe(environment: BotEnvironment) -> Result<(), String> {
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let dir = temp.path().canonicalize().map_err(|e| e.to_string())?;
    fs::write(dir.join("input"), "kipivo-probe\n").map_err(|e| e.to_string())?;
    fs::write(dir.join(".env"), "excluded").map_err(|e| e.to_string())?;
    let check = if environment == BotEnvironment::Local {
        ""
    } else {
        r#"
        test "$PWD" = /work
        test ! -w /
        test ! -S /var/run/docker.sock
        for dev in /sys/class/net/*; do test "$dev" = /sys/class/net/lo; done
        uid=
        while read -r key real rest; do
          if test "$key" = Uid:; then uid=$real; fi
        done </proc/self/status
        test "$uid" = 65534
        "#
    };
    let script = format!(
        r#"set -eu
        {check}
        test ! -e .env
        test -z "${{KIPIVO_BOT_REMOTE_HOST:-}}"
        read -r marker <input
        printf '%s' "$marker" >output
    "#
    );
    let output = super::run(
        &dir,
        &script,
        environment,
        Some(60000),
        &AtomicBool::new(false),
    )?;
    if !output.status.success()
        || fs::read(dir.join("output")).as_deref().ok() != Some(b"kipivo-probe")
    {
        return Err(
            "Sandbox probe failed. Check shell tools, isolation, quotas and snapshot copy".into(),
        );
    }
    Ok(())
}

pub fn diagnose(args: &[String]) -> Result<Value, String> {
    let args = args.iter().map(String::as_str).collect::<Vec<_>>();
    let (action, env) = match args.as_slice() {
        ["preview", "--root", path] => return preview(path, false),
        ["preview", "--root", path, "--paths"] => return preview(path, true),
        [action @ ("check" | "probe"), env] | [action @ "prepare", env, "--confirm"] => {
            (*action, *env)
        }
        _ => return Err(USAGE.into()),
    };
    let environment = match env {
        "local" if action != "prepare" => BotEnvironment::Local,
        "remote" => BotEnvironment::Remote,
        "container" => BotEnvironment::Container,
        _ => return Err(USAGE.into()),
    };
    if !cfg!(unix) {
        return Err("Bot execution requires a Unix runner".into());
    }
    let mut result = if environment == BotEnvironment::Local {
        super::validate(environment)?;
        json!({"transport":"local"})
    } else {
        docker::preflight(environment, action == "prepare")?
    };
    let tested = action != "check";
    if tested {
        probe(environment)?;
    }
    result["environment"] = json!(environment);
    result["probe"] = json!(tested);
    result["projectUploaded"] = json!(false);
    Ok(result)
}
