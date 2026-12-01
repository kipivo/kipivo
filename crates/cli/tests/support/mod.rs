use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    process::{Command, Output},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

pub const PROJECT: &str = "01912345-aaaa-7abc-8abc-012345678901";
pub const WORKSPACE: &str = "01912345-bbbb-7abc-8abc-012345678902";
pub const RUN: &str = "01912345-cccc-7abc-8abc-012345678903";
pub const BOT: &str = "01912345-dddd-7abc-8abc-012345678904";
pub const APPROVAL: &str = "01912345-eeee-7abc-8abc-012345678905";
pub const SESSION: &str = "01912345-ffff-7abc-8abc-012345678906";
pub const SHA: &str = "fff001fff001fff001fff001fff001fff001fff0";
pub const USER_TOKEN: &str = "fixtureCLIUserCredentialValue12345";
pub const RUNNER_TOKEN: &str = "kr_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";

pub fn command(home: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_kipivo"));
    command
        .env("KIPIVO_HOME", home)
        .env_remove("KIPIVO_API_URL")
        .env_remove("KIPIVO_WORKSPACE_ID")
        .env_remove("KIPIVO_RUNNER_KIND")
        .env_remove("NO_COLOR");
    command
}

pub fn run(home: &Path, args: &[&str]) -> Output {
    command(home).args(args).output().expect("run kipivo")
}

pub fn success(output: Output) -> String {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).expect("UTF-8 CLI output")
}

pub fn value(output: Output) -> Value {
    serde_json::from_str(&success(output)).expect("JSON CLI output")
}

pub fn git(path: &Path, args: &[&str]) {
    let result = Command::new("git")
        .arg("-C")
        .arg(path)
        .args(args)
        .output()
        .expect("run git");
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}

pub fn repo(path: &Path) {
    std::fs::create_dir_all(path).unwrap();
    git(path, &["init", "-b", "main"]);
    git(
        path,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "--allow-empty",
            "-m",
            "fixture",
        ],
    );
    git(
        path,
        &[
            "remote",
            "add",
            "origin",
            "https://example.invalid/project.git",
        ],
    );
}

#[derive(Clone)]
pub struct Request {
    pub path: String,
    pub authorization: String,
    pub body: Value,
}

pub struct Response {
    status: &'static str,
    content_type: &'static str,
    body: String,
}

impl Response {
    pub fn json(value: Value) -> Self {
        Self {
            status: "200 OK",
            content_type: "application/json",
            body: value.to_string(),
        }
    }

    pub fn rpc(value: Value) -> Self {
        Self::json(json!({"json": value}))
    }

    pub fn sse(body: String) -> Self {
        Self {
            status: "200 OK",
            content_type: "text/event-stream",
            body,
        }
    }

    pub fn with_status(mut self, status: &'static str) -> Self {
        self.status = status;
        self
    }
}

pub struct Mock {
    pub url: String,
    pub requests: Arc<Mutex<Vec<Request>>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Mock {
    pub fn start(handler: impl Fn(&Request, &str) -> Response + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let stop = Arc::new(AtomicBool::new(false));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let worker_stop = stop.clone();
        let worker_requests = requests.clone();
        let worker_url = url.clone();
        let handler = Arc::new(handler);
        let thread = thread::spawn(move || {
            let mut connections = Vec::new();
            while !worker_stop.load(Ordering::Relaxed) {
                let Ok((stream, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(2));
                    continue;
                };
                let handler = handler.clone();
                let requests = worker_requests.clone();
                let url = worker_url.clone();
                connections.push(thread::spawn(move || {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    if let Err(error) = serve(stream, &url, &requests, &*handler)
                        && !matches!(
                            error.kind(),
                            std::io::ErrorKind::BrokenPipe
                                | std::io::ErrorKind::ConnectionReset
                                | std::io::ErrorKind::WouldBlock
                                | std::io::ErrorKind::TimedOut
                        )
                    {
                        panic!("mock HTTP failure: {error}");
                    }
                }));
            }
            for connection in connections {
                connection.join().unwrap();
            }
        });
        Self {
            url,
            requests,
            stop,
            thread: Some(thread),
        }
    }
}

fn serve(
    mut stream: TcpStream,
    url: &str,
    requests: &Mutex<Vec<Request>>,
    handler: &impl Fn(&Request, &str) -> Response,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(&mut stream);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let Some(path) = line.split_ascii_whitespace().nth(1).map(str::to_owned) else {
        return Ok(());
    };
    let mut length = 0;
    let mut authorization = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 || line == "\r\n" {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            match key.to_ascii_lowercase().as_str() {
                "authorization" => authorization = value.trim().to_owned(),
                "content-length" => length = value.trim().parse().unwrap(),
                _ => {}
            }
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;
    let request = Request {
        path,
        authorization,
        body: serde_json::from_slice(&body).unwrap_or(Value::Null),
    };
    requests.lock().unwrap().push(request.clone());
    let response = handler(&request, url);
    write!(
        stream,
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        response.status,
        response.content_type,
        response.body.len(),
        response.body
    )
}

impl Drop for Mock {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let result = thread.join();
            if !thread::panicking() {
                result.unwrap();
            }
        }
    }
}
