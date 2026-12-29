#[cfg(target_os = "macos")]
use std::path::Path;
use std::path::PathBuf;

use crate::paths::{canonical_root, resolve_inside_dir, validate_no_control};

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) struct ExecOptions {
    root: PathBuf,
    cwd: PathBuf,
    scratch: Option<PathBuf>,
    allow_read: Vec<PathBuf>,
    allow_write: bool,
    allow_net: bool,
    command: String,
    args: Vec<String>,
}

pub(super) fn parse_exec_args(args: &[String]) -> Result<ExecOptions, String> {
    let mut root_raw: Option<String> = None;
    let mut cwd_raw: Option<String> = None;
    let mut scratch_raw: Option<String> = None;
    let mut allow_read_raw: Vec<String> = Vec::new();
    let mut allow_write = false;
    let mut allow_net = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--root" => {
                i += 1;
                root_raw = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --root".to_string())?
                        .clone(),
                );
            }
            "--cwd" => {
                i += 1;
                cwd_raw = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --cwd".to_string())?
                        .clone(),
                );
            }
            "--scratch" => {
                i += 1;
                scratch_raw = Some(
                    args.get(i)
                        .ok_or_else(|| "missing value for --scratch".to_string())?
                        .clone(),
                );
            }
            "--allow-read" => {
                i += 1;
                if allow_read_raw.len() >= 16 {
                    return Err("too many --allow-read paths".to_string());
                }
                allow_read_raw.push(
                    args.get(i)
                        .ok_or_else(|| "missing value for --allow-read".to_string())?
                        .clone(),
                );
            }
            "--allow-write" => allow_write = true,
            "--allow-net" => allow_net = true,
            "--" => {
                i += 1;
                break;
            }
            flag if flag.starts_with('-') => return Err(format!("unknown exec flag: {flag}")),
            _ => break,
        }
        i += 1;
    }

    let root = canonical_root(
        root_raw
            .as_deref()
            .ok_or_else(|| "missing required --root".to_string())?,
    )?;
    let cwd = match cwd_raw.as_deref() {
        Some(raw) => resolve_inside_dir(&root, raw)?,
        None => root.clone(),
    };
    let scratch = match scratch_raw.as_deref() {
        Some(raw) => Some(canonical_root(raw)?),
        None => None,
    };
    let mut allow_read = Vec::with_capacity(allow_read_raw.len());
    for raw in &allow_read_raw {
        allow_read.push(canonical_root(raw)?);
    }

    let command = args
        .get(i)
        .ok_or_else(|| "missing command to execute".to_string())?
        .clone();
    if command.is_empty() || command.len() > 1024 {
        return Err("invalid command".to_string());
    }
    validate_no_control(&command)?;
    let cmd_args = args[i + 1..].to_vec();
    if cmd_args.len() > 256 {
        return Err("too many command arguments".to_string());
    }

    Ok(ExecOptions {
        root,
        cwd,
        scratch,
        allow_read,
        allow_write,
        allow_net,
        command,
        args: cmd_args,
    })
}

#[cfg(target_os = "macos")]
fn sbpl_escape(path: &Path) -> Result<String, String> {
    let text = path
        .to_str()
        .ok_or_else(|| "non-utf8 path cannot be sandboxed".to_string())?;
    validate_no_control(text)?;
    let mut out = String::with_capacity(text.len() + 8);
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            c => out.push(c),
        }
    }
    Ok(out)
}

#[cfg(target_os = "macos")]
fn build_seatbelt_profile(opts: &ExecOptions) -> Result<String, String> {
    let root = sbpl_escape(&opts.root)?;
    let mut rules = String::new();
    rules.push_str("(version 1)\n");
    rules.push_str("(deny default)\n");
    rules.push_str("(allow process-exec)\n");
    rules.push_str("(allow process-fork)\n");
    rules.push_str("(allow signal (target self))\n");
    rules.push_str("(allow signal (target same-sandbox))\n");
    rules.push_str("(allow process-info* (target self))\n");
    rules.push_str("(allow sysctl-read)\n");
    rules.push_str("(allow mach-lookup)\n");
    rules.push_str("(allow ipc-posix-shm*)\n");
    rules.push_str("(allow file-read-metadata)\n");
    rules.push_str(
        "(allow file-map-executable\n\
         \x20 (subpath \"/usr\")\n\
         \x20 (subpath \"/bin\")\n\
         \x20 (subpath \"/sbin\")\n\
         \x20 (subpath \"/System\")\n\
         \x20 (subpath \"/Library\")\n\
         \x20 (subpath \"/opt/homebrew\")\n\
         )\n",
    );
    rules.push_str(&format!(
        "(allow file-map-executable (subpath \"{root}\"))\n"
    ));
    rules.push_str(
        "(allow file-ioctl (literal \"/dev/null\") (literal \"/dev/tty\") (literal \"/dev/urandom\") (literal \"/dev/random\"))\n",
    );
    rules.push_str(
        "(allow file-read*\n\
         \x20 (literal \"/\")\n\
         \x20 (subpath \"/usr\")\n\
         \x20 (subpath \"/bin\")\n\
         \x20 (subpath \"/sbin\")\n\
         \x20 (subpath \"/System\")\n\
         \x20 (subpath \"/Library\")\n\
         \x20 (subpath \"/opt/homebrew\")\n\
         \x20 (subpath \"/private/var/db\")\n\
         \x20 (subpath \"/dev\")\n\
         \x20 (literal \"/private/etc/localtime\")\n\
         \x20 (literal \"/etc/localtime\")\n\
         \x20 (literal \"/private/etc/hosts\")\n\
         \x20 (literal \"/private/etc/resolv.conf\")\n\
         \x20 (subpath \"/private/etc/ssl\")\n\
         )\n",
    );
    rules.push_str(&format!("(allow file-read* (subpath \"{root}\"))\n"));
    rules.push_str(
        "(allow file-write*\n\
         \x20 (literal \"/dev/null\")\n\
         \x20 (literal \"/dev/zero\")\n\
         \x20 (literal \"/dev/tty\")\n\
         \x20 (literal \"/dev/stdout\")\n\
         \x20 (literal \"/dev/stderr\")\n\
         \x20 (subpath \"/dev/fd\")\n\
         )\n",
    );

    if opts.allow_write {
        rules.push_str(&format!("(allow file-write* (subpath \"{root}\"))\n"));
    }
    if let Some(scratch) = opts.scratch.as_deref() {
        let escaped = sbpl_escape(scratch)?;
        rules.push_str(&format!("(allow file-read* (subpath \"{escaped}\"))\n"));
        rules.push_str(&format!("(allow file-write* (subpath \"{escaped}\"))\n"));
        rules.push_str(&format!(
            "(allow file-map-executable (subpath \"{escaped}\"))\n"
        ));
    }
    for dir in &opts.allow_read {
        let escaped = sbpl_escape(dir)?;
        rules.push_str(&format!("(allow file-read* (subpath \"{escaped}\"))\n"));
        rules.push_str(&format!(
            "(allow file-map-executable (subpath \"{escaped}\"))\n"
        ));
    }

    // Explicitly deny sensitive config files even if nested under an allowed subtree.
    // In Seatbelt SBPL, more specific / later rules override earlier broad allows.
    rules.push_str("(deny file-read-data (regex #\"/\\.env($|\\.)\"))\n");
    rules.push_str(
        "(deny file-read-data (regex #\"/\\.(ssh|aws|kipivo|kipivo-dev|kipivo-mygo)(/|$)\"))\n",
    );
    rules.push_str("(deny file-write* (regex #\"/\\.env($|\\.)\"))\n");
    rules.push_str(
        "(deny file-write* (regex #\"/\\.(ssh|aws|kipivo|kipivo-dev|kipivo-mygo)(/|$)\"))\n",
    );

    if opts.allow_net {
        rules.push_str("(allow network*)\n");
    }

    Ok(rules)
}

#[cfg(target_os = "macos")]
pub(super) fn run_exec(opts: ExecOptions) -> Result<(), String> {
    use std::env;
    use std::os::unix::process::CommandExt;
    use std::process::Command;

    let profile = build_seatbelt_profile(&opts)?;
    env::set_current_dir(&opts.cwd).map_err(|_| "failed to set working directory".to_string())?;
    let err = Command::new("/usr/bin/sandbox-exec")
        .arg("-p")
        .arg(&profile)
        .arg("--")
        .arg(&opts.command)
        .args(&opts.args)
        .exec();
    Err(format!("failed to exec sandboxed command: {err}"))
}

#[cfg(not(target_os = "macos"))]
pub(super) fn run_exec(_opts: ExecOptions) -> Result<(), String> {
    Err("OS command sandbox is currently supported only on macOS".to_string())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::env;
    use std::fs;
    use std::net::TcpListener;
    use std::process::Command;

    fn run_profile(opts: &ExecOptions) -> std::process::Output {
        let profile = build_seatbelt_profile(opts).expect("profile");
        Command::new("/usr/bin/sandbox-exec")
            .arg("-p")
            .arg(&profile)
            .arg("--")
            .arg(&opts.command)
            .args(&opts.args)
            .current_dir(&opts.cwd)
            .output()
            .expect("sandbox-exec")
    }

    fn temp_dir(label: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!(
            "kipivo-core-sb-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    #[test]
    fn allows_reading_project_and_blocks_outside_and_dotenv() {
        let root = temp_dir("read-root");
        let outside = temp_dir("read-outside");
        fs::write(root.join("ok.txt"), "hello sandbox").unwrap();
        fs::write(root.join(".env"), "SECRET=123").unwrap();
        fs::write(outside.join("secret.txt"), "outside-secret").unwrap();

        let ok = run_profile(&ExecOptions {
            root: root.clone(),
            cwd: root.clone(),
            scratch: None,
            allow_read: vec![],
            allow_write: false,
            allow_net: false,
            command: "/bin/cat".into(),
            args: vec!["ok.txt".into()],
        });
        assert!(
            ok.status.success(),
            "stderr: {}",
            String::from_utf8_lossy(&ok.stderr)
        );
        assert_eq!(String::from_utf8_lossy(&ok.stdout), "hello sandbox");

        let blocked_outside = run_profile(&ExecOptions {
            root: root.clone(),
            cwd: root.clone(),
            scratch: None,
            allow_read: vec![],
            allow_write: false,
            allow_net: false,
            command: "/bin/cat".into(),
            args: vec![outside.join("secret.txt").to_string_lossy().into_owned()],
        });
        assert!(
            !blocked_outside.status.success(),
            "outside read unexpectedly succeeded"
        );
        assert!(!String::from_utf8_lossy(&blocked_outside.stdout).contains("outside-secret"));

        let blocked_env = run_profile(&ExecOptions {
            root: root.clone(),
            cwd: root.clone(),
            scratch: None,
            allow_read: vec![],
            allow_write: false,
            allow_net: false,
            command: "/bin/cat".into(),
            args: vec![".env".into()],
        });
        assert!(
            !blocked_env.status.success(),
            ".env read unexpectedly succeeded"
        );
        assert!(!String::from_utf8_lossy(&blocked_env.stdout).contains("SECRET=123"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn allows_explicit_readonly_toolchain_dir_without_granting_write() {
        let root = temp_dir("ro-root");
        let toolchain = temp_dir("ro-toolchain");
        let outside = temp_dir("ro-outside");
        fs::write(toolchain.join("stdlib.txt"), "go-stdlib").unwrap();
        fs::write(outside.join("secret.txt"), "no-peek").unwrap();

        let parsed = parse_exec_args(&[
            "--root".into(),
            root.to_string_lossy().into_owned(),
            "--allow-read".into(),
            toolchain.to_string_lossy().into_owned(),
            "--".into(),
            "/bin/cat".into(),
            toolchain.join("stdlib.txt").to_string_lossy().into_owned(),
        ])
        .expect("parse --allow-read");
        assert_eq!(parsed.allow_read, vec![toolchain.clone()]);

        let read_ok = run_profile(&parsed);
        assert!(
            read_ok.status.success(),
            "allow-read failed: {}",
            String::from_utf8_lossy(&read_ok.stderr)
        );
        assert_eq!(String::from_utf8_lossy(&read_ok.stdout), "go-stdlib");

        let write_blocked = run_profile(&ExecOptions {
            root: root.clone(),
            cwd: root.clone(),
            scratch: None,
            allow_read: vec![toolchain.clone()],
            allow_write: true,
            allow_net: false,
            command: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                format!("printf nope > '{}'", toolchain.join("mutate.txt").display()),
            ],
        });
        assert!(
            !write_blocked.status.success(),
            "allow-read unexpectedly granted write access"
        );
        assert!(!toolchain.join("mutate.txt").exists());

        let other_blocked = run_profile(&ExecOptions {
            root: root.clone(),
            cwd: root.clone(),
            scratch: None,
            allow_read: vec![toolchain.clone()],
            allow_write: false,
            allow_net: false,
            command: "/bin/cat".into(),
            args: vec![outside.join("secret.txt").to_string_lossy().into_owned()],
        });
        assert!(!other_blocked.status.success());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&toolchain);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn enforces_write_scope_and_readonly_mode() {
        let root = temp_dir("write-root");
        let outside = temp_dir("write-outside");

        let ro = run_profile(&ExecOptions {
            root: root.clone(),
            cwd: root.clone(),
            scratch: None,
            allow_read: vec![],
            allow_write: false,
            allow_net: false,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), "echo nope > blocked.txt".into()],
        });
        assert!(!ro.status.success(), "read-only sandbox allowed write");
        assert!(!root.join("blocked.txt").exists());

        let rw_in = run_profile(&ExecOptions {
            root: root.clone(),
            cwd: root.clone(),
            scratch: None,
            allow_read: vec![],
            allow_write: true,
            allow_net: false,
            command: "/bin/sh".into(),
            args: vec!["-c".into(), "printf inside > allowed.txt".into()],
        });
        assert!(
            rw_in.status.success(),
            "stderr: {}",
            String::from_utf8_lossy(&rw_in.stderr)
        );
        assert_eq!(
            fs::read_to_string(root.join("allowed.txt")).unwrap(),
            "inside"
        );

        let outside_file = outside.join("escape.txt");
        let rw_out = run_profile(&ExecOptions {
            root: root.clone(),
            cwd: root.clone(),
            scratch: None,
            allow_read: vec![],
            allow_write: true,
            allow_net: false,
            command: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                format!("printf escaped > '{}'", outside_file.display()),
            ],
        });
        assert!(
            !rw_out.status.success(),
            "sandbox allowed write outside root"
        );
        assert!(!outside_file.exists());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn blocks_network_by_default() {
        let root = temp_dir("net-root");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let blocked = run_profile(&ExecOptions {
            root: root.clone(),
            cwd: root.clone(),
            scratch: None,
            allow_read: vec![],
            allow_write: false,
            allow_net: false,
            command: "/usr/bin/nc".into(),
            args: vec![
                "-z".into(),
                "-w".into(),
                "1".into(),
                "127.0.0.1".into(),
                port.to_string(),
            ],
        });
        assert!(
            !blocked.status.success(),
            "network connection unexpectedly succeeded without --allow-net"
        );

        let allowed = run_profile(&ExecOptions {
            root: root.clone(),
            cwd: root.clone(),
            scratch: None,
            allow_read: vec![],
            allow_write: false,
            allow_net: true,
            command: "/usr/bin/nc".into(),
            args: vec![
                "-z".into(),
                "-w".into(),
                "1".into(),
                "127.0.0.1".into(),
                port.to_string(),
            ],
        });
        assert!(
            allowed.status.success(),
            "network connection failed even with --allow-net: {}",
            String::from_utf8_lossy(&allowed.stderr)
        );

        let _ = fs::remove_dir_all(&root);
    }
}
