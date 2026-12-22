//! Private pipes between the bundled runner and fixed desktop sidecars.
//! JSON, tool schemas and model-facing results stay in the TypeScript runner.
use super::ProcessTree;
use crate::{AgentError, ChatAccess, executable};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::mpsc,
    task::JoinSet,
    time::timeout,
};

pub(super) const PREFIX: char = '\u{1e}';
const LIMIT: u64 = 512 * 1024;
pub(super) const SEARCH_EXCLUDES: &[&str] = &[
    "!.git",
    "!.pi",
    "!.codex",
    "!.agents",
    "!.kipivo",
    "!.kipivo-dev",
    "!.env",
    "!.env.*",
    "!.ssh",
    "!.aws",
    "!.npmrc",
    "!.netrc",
    "!.pgpass",
    "!id_rsa",
    "!id_ed25519",
    "!id_ecdsa",
    "!id_dsa",
    "!*.pem",
    "!*.key",
    "!*.p12",
    "!*.pfx",
    "!*.kdbx",
    "!node_modules",
    "!target",
];

pub(super) struct Session {
    root: PathBuf,
    access: ChatAccess,
    browser: Option<Browser>,
    closing: JoinSet<()>,
}

impl Session {
    pub(super) fn new(root: PathBuf, access: ChatAccess) -> Self {
        Self {
            root,
            access,
            browser: None,
            closing: JoinSet::new(),
        }
    }

    // Only the trusted runner's stdout can request work. One call is in flight;
    // a matching cancel may race its reply. Never send tool records to the UI.
    pub(super) async fn serve(
        &mut self,
        mut requests: mpsc::Receiver<String>,
        replies: mpsc::Sender<String>,
    ) -> Result<(), AgentError> {
        use AgentError::ProcessFailed;
        while let Some(line) = requests.recv().await {
            let (id, request) = line[1..].split_once('\t').ok_or(ProcessFailed)?;
            let id = id.parse::<u32>().map_err(|_| ProcessFailed)?;
            if request == "cancel" {
                continue;
            }
            let result = tokio::select! {
                reply = self.run(request) => reply,
                next = requests.recv() => {
                    if next != Some(format!("{PREFIX}{id}\tcancel")) {
                        return Err(ProcessFailed);
                    }
                    Err("cancelled")
                }
            };
            let output = match result {
                Ok((status, text)) => {
                    // Both tools emit JSON lines. A raw record separator is never JSON data.
                    let body = text.replace('\r', "").replace('\n', "\x1e");
                    format!("{PREFIX}{id}\t{status}\t{body}")
                }
                Err(code) => format!("{PREFIX}{id}\t{code}\t"),
            };
            replies.send(output).await.map_err(|_| ProcessFailed)?;
        }
        Ok(())
    }

    async fn run(&mut self, request: &str) -> Output {
        let (kind, args) = request.split_once('\t').ok_or("invalid")?;
        if kind == "close" {
            self.close_browser();
            return Ok(("ok", String::new()));
        }
        let (option, input) = args.split_once('\t').ok_or("invalid")?;
        match kind {
            "search" if !input.is_empty() && input.len() <= 2048 => {
                let root = self.root.canonicalize().map_err(|_| "invalid")?;
                #[cfg(windows)]
                let root = dunce::simplified(&root);
                if root != self.root {
                    return Err("invalid");
                }
                let mut cmd = command(false)?;
                cmd.current_dir(&self.root).args([
                    "--no-config",
                    "--no-follow",
                    "--no-messages",
                    "--json",
                    "--no-ignore-global",
                    "--no-ignore-parent",
                    "--no-require-git",
                    "--threads=2",
                    "--max-filesize=1M",
                    "--max-count=41",
                    "--regex-size-limit=1M",
                    "--hidden",
                ]);
                for glob in SEARCH_EXCLUDES {
                    cmd.arg("--glob").arg(glob);
                }
                match option {
                    "literal" => {
                        cmd.arg("--fixed-strings");
                    }
                    "literal-i" => {
                        cmd.args(["--fixed-strings", "--ignore-case"]);
                    }
                    "regex-i" => {
                        cmd.arg("--ignore-case");
                    }
                    "regex" => {}
                    _ => return Err("invalid"),
                }
                // Patterns, including leading dashes, never become process arguments.
                cmd.args(["-f", "-", "."]);
                invoke(cmd, input, None).await
            }
            "browser" if self.access == ChatAccess::FullAccess && input.len() <= 16384 => {
                if option.is_empty()
                    || option.len() > 253
                    || !option
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
                {
                    return Err("invalid");
                }
                if self.browser.as_ref().is_some_and(|b| b.host != option) {
                    self.close_browser();
                }
                if self.browser.is_none() {
                    // Bound concurrent browser lifetimes even if a model rapidly changes hosts.
                    while self.closing.len() >= 2 {
                        self.closing.join_next().await;
                    }
                    self.browser = Some(Browser {
                        home: tempfile::Builder::new()
                            .prefix("kv-")
                            .tempdir()
                            .map_err(|_| "unavailable")?,
                        host: option.into(),
                        #[cfg(windows)]
                        jobs: Vec::new(),
                    });
                }
                let browser = self.browser.as_mut().ok_or("unavailable")?;
                let mut cmd = browser.command()?;
                cmd.args(["batch", "--json", "--omit-command", "--bail"]);
                invoke(cmd, input, Some(browser)).await
            }
            _ => Err("invalid"),
        }
    }

    // A close can queue behind a navigation. Retire its isolated session now,
    // let agent-browser reap Chrome, and keep accepting prompts and aborts.
    fn close_browser(&mut self) {
        if let Some(browser) = self.browser.take() {
            while self.closing.try_join_next().is_some() {}
            self.closing.spawn(browser.close());
        }
    }

    pub(super) async fn close(&mut self) {
        self.close_browser();
        while self.closing.join_next().await.is_some() {}
    }
}

fn command(browser: bool) -> Result<Command, &'static str> {
    let mut cmd = Command::new(executable::tool_path(browser).ok_or("unavailable")?);
    cmd.env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    for key in ["SystemRoot", "WINDIR", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    Ok(cmd)
}

struct Browser {
    // Windows jobs must outlive the short-lived CLI clients that launch the daemon.
    #[cfg(windows)]
    jobs: Vec<ProcessTree>,
    home: TempDir,
    host: String,
}

impl Browser {
    async fn close(mut self) {
        if let Ok(mut cmd) = self.command() {
            cmd.arg("close");
            let _ = invoke(cmd, "", Some(&mut self)).await;
        }
    }

    fn command(&self) -> Result<Command, &'static str> {
        let mut cmd = command(true)?;
        let home = self.home.path();
        for key in [
            "HOME",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "CFFIXED_USER_HOME",
            "TMPDIR",
            "TEMP",
            "TMP",
            "AGENT_BROWSER_SOCKET_DIR",
        ] {
            cmd.env(key, home);
        }
        #[cfg(unix)]
        cmd.env("PATH", "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin");
        cmd.current_dir(home)
            .env("AGENT_BROWSER_DEFAULT_TIMEOUT", "8000")
            .env("AGENT_BROWSER_ALLOWED_DOMAINS", &self.host)
            .env(
                "AGENT_BROWSER_SESSION",
                home.file_name().ok_or("unavailable")?,
            )
            .env("AGENT_BROWSER_IDLE_TIMEOUT_MS", "90000")
            .env("AGENT_BROWSER_DOWNLOAD_PATH", home)
            .env("AGENT_BROWSER_NO_WEBMCP", "1")
            .args(["--no-auto-connect", "--max-output", "8000"]);
        Ok(cmd)
    }
}

type Output = Result<(&'static str, String), &'static str>;

async fn invoke(cmd: Command, input: &str, browser: Option<&mut Browser>) -> Output {
    let search = browser.is_none();
    let mut process = ProcessTree::spawn(cmd).map_err(|_| "unavailable")?;
    let child = process.child.inner_mut();
    let mut stdin = child.stdin().take().ok_or("failed")?;
    let mut stdout = child.stdout().take().ok_or("failed")?.take(LIMIT);
    let exchange = async {
        stdin
            .write_all(input.as_bytes())
            .await
            .map_err(|_| "failed")?;
        drop(stdin);
        let mut bytes = Vec::new();
        stdout.read_to_end(&mut bytes).await.map_err(|_| "failed")?;
        if stdout.limit() == 0 {
            if !search {
                return Err("limit");
            }
            let end = bytes.iter().rposition(|b| *b == b'\n').unwrap_or(0);
            return Ok((
                "truncated",
                String::from_utf8(bytes[..end].to_vec()).map_err(|_| "failed")?,
            ));
        }
        let status = child.wait().await.map_err(|_| "failed")?;
        if !status.success() && !(search && status.code() == Some(1)) {
            return Err("failed");
        }
        Ok(("ok", String::from_utf8(bytes).map_err(|_| "failed")?))
    };
    let result = timeout(Duration::from_secs(if search { 10 } else { 25 }), exchange)
        .await
        .unwrap_or(Err("timeout"));
    if matches!(result, Ok(("ok", _))) {
        process.armed = false;
        #[cfg(windows)]
        if let Some(browser) = browser {
            browser.jobs.push(process);
        }
    } else {
        process.terminate();
        let _ = process.child.inner_mut().wait().await;
    }
    result
}
