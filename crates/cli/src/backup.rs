use anyhow::{Context, Result, bail, ensure};
use kipivo_runner::api_url;
use reqwest::{Client, StatusCode, redirect::Policy};
use serde::Deserialize;
use serde_json::json;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::time::Instant;
use url::Url;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportRequest {
    request_id: String,
    secret: String,
    confirmation_code: String,
    verification_url: String,
    expires_in: u64,
}

pub async fn export(api: &str, workspace: &str, output: &Path, no_open: bool) -> Result<()> {
    let api = api_url(api)?;
    ensure!(!output.try_exists()?, "destination already exists");
    let client = Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(60))
        .build()?;
    let request: ExportRequest = client
        .post(api.join("/api/workspace-exports/request")?)
        .json(&json!({ "workspaceId": workspace }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await
        .context("invalid export authorization response")?;
    let verification = Url::parse(&request.verification_url).context("invalid verification URL")?;
    let path = format!("/api/workspace-exports/{}/approve", request.request_id);
    ensure!(
        verification.origin() == api.origin()
            && verification.username().is_empty()
            && verification.password().is_none()
            && verification.path() == path
            && verification.query().is_none()
            && verification.fragment().is_none()
            && request.request_id.len() == 36
            && request
                .request_id
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() || byte == b'-'),
        "unexpected export verification address"
    );
    println!(
        "Open {verification} and enter code {}",
        request.confirmation_code
    );
    io::stdout().flush()?;
    if !no_open && open::that_detached(verification.as_str()).is_err() {
        eprintln!("Open the address shown above to authorize the export.");
    }
    let deadline = Instant::now() + Duration::from_secs(request.expires_in.min(300));
    let endpoint = api.join(&format!(
        "/api/workspace-exports/{}/redeem",
        request.request_id
    ))?;
    let payload = json!({ "secret": request.secret });
    loop {
        let interval = Duration::from_secs(2);
        ensure!(
            Instant::now() + interval < deadline,
            "export authorization expired"
        );
        tokio::time::sleep(interval).await;
        let response = client.post(endpoint.clone()).json(&payload).send().await?;
        match response.status() {
            StatusCode::ACCEPTED => continue,
            StatusCode::OK => {
                ensure!(
                    response
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|value| value.to_str().ok())
                        .is_some_and(|value| value.starts_with("application/json")),
                    "invalid export response type"
                );
                save_archive(response, output).await?;
                println!("Workspace backup saved to {}", output.display());
                return Ok(());
            }
            other => bail!("export authorization failed ({other})"),
        }
    }
}

async fn save_archive(mut response: reqwest::Response, output: &Path) -> Result<()> {
    let sequence = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
    let scratch = output.with_file_name(format!(
        ".kipivo-export-{}-{sequence}.part",
        std::process::id()
    ));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&scratch)
        .context("could not create a private export file")?;
    let result = async {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        while let Some(chunk) = response.chunk().await? {
            file.write_all(&chunk)?;
        }
        file.sync_all()?;
        drop(file);
        fs::hard_link(&scratch, output)
            .context("could not publish the backup at the requested path")
    }
    .await;
    let _ = fs::remove_file(scratch);
    result
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read};
    use std::net::TcpListener;
    use std::os::unix::fs::PermissionsExt;

    #[tokio::test]
    async fn writes_only_the_authorized_archive_with_private_permissions() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let verification_origin = origin.clone();
        let request_id = "018f47ca-d1b0-7ec0-81a2-111111111111";
        let verification =
            format!("{verification_origin}/api/workspace-exports/{request_id}/approve");
        let secret = "fixture-one-use-export-secret";
        let archive = r#"{"manifest":{"schemaVersion":1},"memories":[]}"#;
        let worker = std::thread::spawn(move || {
            for (index, incoming) in server.incoming().take(2).enumerate() {
                let mut socket = incoming.unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&mut socket);
                let mut header = String::new();
                let mut line = String::new();
                let mut length = 0;
                loop {
                    line.clear();
                    reader.read_line(&mut line).unwrap();
                    if line.is_empty() || line == "\r\n" {
                        break;
                    }
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length: ")
                    {
                        length = value.trim().parse::<usize>().unwrap();
                    }
                    header.push_str(&line);
                }
                assert!(!header.to_ascii_lowercase().contains("authorization:"));
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
                let (status, content) = if index == 0 {
                    assert!(header.starts_with("POST /api/workspace-exports/request "));
                    assert_eq!(body, json!({"workspaceId": request_id}));
                    ("201 Created", json!({
                        "requestId": request_id, "confirmationCode": "ABCD01234567", "secret": secret,
                        "verificationUrl": verification, "expiresIn": 30,
                    }).to_string())
                } else {
                    assert!(
                        header.starts_with(&format!(
                            "POST /api/workspace-exports/{request_id}/redeem "
                        ))
                    );
                    assert_eq!(body, json!({"secret": secret}));
                    ("200 OK", archive.to_owned())
                };
                write!(socket, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{content}", content.len()).unwrap();
            }
        });
        let folder = std::env::temp_dir().join(format!(
            "kipivo-cli-export-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&folder).unwrap();
        let path = folder.join("backup.json");
        let done = export(&origin, request_id, &path, true).await;
        worker.join().unwrap();
        let permissions = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        let body = fs::read_to_string(&path).unwrap();
        let entries = fs::read_dir(&folder).unwrap().count();
        fs::remove_dir_all(folder).unwrap();
        done.unwrap();
        assert_eq!(permissions, 0o600);
        assert_eq!(body, archive);
        assert_eq!(entries, 1);
    }
}
