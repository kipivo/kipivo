use crate::wire::valid_id;
use anyhow::{Context, Result, ensure};
use reqwest::{Client, Url, header};
use sha2::{Digest, Sha256};
use std::{
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{fs, io::AsyncWriteExt};

pub(crate) const MAX_FILE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_RUN_BYTES: u64 = 64 * 1024 * 1024;
const PULL_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Clone)]
pub(crate) struct AttachmentClient {
    http: Client,
    origin: Url,
    authorization: header::HeaderValue,
}

impl AttachmentClient {
    pub(crate) fn new(origin: Url, authorization: header::HeaderValue) -> Result<Self> {
        let http = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(PULL_TIMEOUT)
            .build()?;
        Ok(Self {
            http,
            origin,
            authorization,
        })
    }

    pub(crate) async fn upload_artifact(
        &self,
        run: &str,
        kind: &str,
        name: &str,
        mime: &str,
        content: Vec<u8>,
    ) -> Result<String> {
        self.upload(run, &format!("artifacts/{kind}"), name, mime, content)
            .await
    }

    pub(crate) async fn upload_preview_asset(
        &self,
        run: &str,
        name: &str,
        mime: &str,
        content: Vec<u8>,
    ) -> Result<String> {
        self.upload(run, "preview-assets", name, mime, content)
            .await
    }

    pub(crate) fn bearer_token(&self) -> Option<&str> {
        self.authorization.to_str().ok()?.strip_prefix("Bearer ")
    }

    async fn upload(
        &self,
        run: &str,
        endpoint: &str,
        name: &str,
        mime: &str,
        content: Vec<u8>,
    ) -> Result<String> {
        #[derive(serde::Deserialize)]
        struct Uploaded {
            id: String,
        }
        ensure!(valid_id(run), "Invalid run ID");
        let response = self
            .http
            .post(
                self.origin
                    .join(&format!("/api/runner/runs/{run}/{endpoint}"))?,
            )
            .header(header::AUTHORIZATION, self.authorization.clone())
            .header(header::CONTENT_TYPE, mime)
            .header(
                "X-Kipivo-Filename",
                percent_encoding::utf8_percent_encode(name, percent_encoding::NON_ALPHANUMERIC)
                    .to_string(),
            )
            .body(content)
            .send()
            .await?
            .error_for_status()?;
        // Keep the control-plane reply bounded before decoding it.
        let mut response = response;
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                body.len() + chunk.len() <= 1024,
                "Invalid artifact upload response"
            );
            body.extend_from_slice(&chunk);
        }
        let uploaded: Uploaded = serde_json::from_slice(&body)?;
        ensure!(valid_id(&uploaded.id), "Invalid uploaded artifact ID");
        Ok(uploaded.id)
    }

    pub(crate) async fn pull(
        &self,
        run: &str,
        directory: &Path,
        ids: &[String],
    ) -> Result<PathBuf> {
        tokio::time::timeout(PULL_TIMEOUT, self.download(run, directory, ids))
            .await
            .context("Attachment download timed out")?
    }

    async fn download(&self, run: &str, directory: &Path, ids: &[String]) -> Result<PathBuf> {
        ensure!(
            valid_id(run) && ids.iter().all(|id| valid_id(id)),
            "Invalid attachment ID"
        );
        let destination = directory.join("attachments");
        let group = crate::process::sandbox_executor_group();
        let incoming = tempfile::tempdir_in(directory)?;
        let mut total = 0;
        for id in ids {
            let mut response = self
                .http
                .get(
                    self.origin
                        .join(&format!("/api/runner/runs/{run}/files/{id}"))?,
                )
                .header(header::AUTHORIZATION, self.authorization.clone())
                .send()
                .await
                .map_err(|_| anyhow::anyhow!("Attachment request failed"))?;
            ensure!(
                response.status().is_success(),
                "Attachment download failed ({})",
                response.status()
            );
            let declared = response
                .content_length()
                .context("Attachment length missing")?;
            ensure!(
                declared > 0 && declared <= MAX_FILE_BYTES && total + declared <= MAX_RUN_BYTES,
                "Attachment download exceeds the size limit"
            );
            let digest = response
                .headers()
                .get("X-Kipivo-SHA256")
                .and_then(|value| value.to_str().ok())
                .filter(|value| {
                    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
                })
                .context("Attachment digest missing")?
                .to_owned();
            let name = response
                .headers()
                .get(header::CONTENT_DISPOSITION)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.split_once("filename*=UTF-8''"))
                .map(|(_, value)| value)
                .and_then(|value| {
                    percent_encoding::percent_decode_str(value)
                        .decode_utf8()
                        .ok()
                });
            let path = incoming
                .path()
                .join(format!("{id}-{}", safe_filename(name.as_deref())));
            let mut output = fs::File::create_new(&path).await?;
            let mut hasher = Sha256::new();
            let mut received = 0;
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| anyhow::anyhow!("Attachment stream ended early"))?
            {
                received += chunk.len() as u64;
                ensure!(
                    received <= declared,
                    "Attachment download exceeds the size limit"
                );
                hasher.update(&chunk);
                output.write_all(&chunk).await?;
            }
            let actual: String = hasher
                .finalize()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            ensure!(
                received == declared && actual == digest,
                "Attachment integrity check failed"
            );
            output.sync_all().await?;
            if let Some(group) = group {
                allow_group(&path, group, 0o440)?;
            } else {
                fs::set_permissions(&path, std::fs::Permissions::from_mode(0o400)).await?;
            }
            total += received;
        }
        if let Some(group) = group {
            // Keep the spool private while permitting traversal to these read-only files.
            let spool = directory.join("events.jsonl");
            if spool.exists() {
                fs::set_permissions(spool, std::fs::Permissions::from_mode(0o600)).await?;
            }
            let runs = directory.parent().context("Missing parent run directory")?;
            allow_group(runs, group, 0o710)?;
            allow_group(directory, group, 0o710)?;
            allow_group(incoming.path(), group, 0o750)?;
        }
        fs::rename(incoming.path(), &destination).await?;
        Ok(destination)
    }
}

fn allow_group(path: &Path, group: u32, mode: u32) -> Result<()> {
    std::os::unix::fs::chown(path, None, Some(group))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))?;
    Ok(())
}

fn safe_filename(value: Option<&str>) -> String {
    let name: String = value
        .unwrap_or("")
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .filter(|character| !character.is_control())
        .take(45)
        .collect();
    match name.trim() {
        "" | "." | ".." => "attachment".into(),
        name => name.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RUN: &str = "018f47ca-d1b0-7ec0-81a2-111111111111";
    const FILE: &str = "018f47ca-d1b0-7ec0-81a2-222222222222";

    async fn fixture(
        length: u64,
    ) -> Result<(AttachmentClient, tokio::task::JoinHandle<Result<()>>)> {
        use tokio::io::AsyncBufReadExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let origin = Url::parse(&format!("http://{}/", listener.local_addr()?))?;
        let reply = tokio::spawn(async move {
            let (socket, _) = listener.accept().await?;
            let mut socket = tokio::io::BufReader::new(socket);
            let mut request = String::new();
            loop {
                let mut line = String::new();
                if socket.read_line(&mut line).await? == 0 || line == "\r\n" {
                    break;
                }
                request.push_str(&line);
            }
            assert!(
                request.starts_with(&format!("GET /api/runner/runs/{RUN}/files/{FILE} HTTP/1.1"))
            );
            assert!(
                request
                    .to_ascii_lowercase()
                    .contains("authorization: bearer fixture\r\n")
            );
            let digest: String = Sha256::digest(b"hello")
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            let headers = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nX-Kipivo-SHA256: {digest}\r\nContent-Disposition: attachment; filename*=UTF-8''..%2Fnotes.txt\r\nConnection: close\r\n\r\n"
            );
            socket.write_all(headers.as_bytes()).await?;
            if length == 5 {
                socket.write_all(b"he").await?;
                tokio::task::yield_now().await;
                socket.write_all(b"llo").await?;
            }
            Ok(())
        });
        Ok((
            AttachmentClient::new(origin, header::HeaderValue::from_static("Bearer fixture"))?,
            reply,
        ))
    }

    #[tokio::test]
    async fn streams_and_verifies_a_bounded_attachment() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let (client, server) = fixture(5).await?;
        let output = client.pull(RUN, directory.path(), &[FILE.into()]).await?;
        server.await??;
        let file = output.join(format!("{FILE}-notes.txt"));
        assert_eq!(fs::read(&file).await?, b"hello");
        assert_eq!(
            fs::metadata(&file).await?.permissions().mode() & 0o777,
            0o400
        );
        Ok(())
    }

    #[tokio::test]
    async fn rejects_an_oversized_response_without_leaving_partial_files() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let (client, server) = fixture(MAX_FILE_BYTES + 1).await?;
        let error = client
            .pull(RUN, directory.path(), &[FILE.into()])
            .await
            .unwrap_err();
        server.await??;
        assert!(error.to_string().contains("size limit"));
        assert!(
            fs::read_dir(directory.path())
                .await?
                .next_entry()
                .await?
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn filenames_stay_in_the_attachment_directory() {
        assert_eq!(safe_filename(Some("../../foo.log")), "foo.log");
        assert_eq!(safe_filename(Some("..\\..\\截图.png")), "截图.png");
        assert_eq!(safe_filename(Some("../..")), "attachment");
        assert_eq!(safe_filename(Some("\0")), "attachment");
    }
}
