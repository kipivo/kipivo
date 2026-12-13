use super::{SseFramePayload, frames::SseLineParser};
use crate::uds_bridge::DaemonDiscovery;
use http_body_util::{BodyExt, Empty};
use hyper::{Request, StatusCode, body::Bytes, client::conn::http1};
use hyper_util::rt::TokioIo;
use std::io;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};

pub(super) async fn stream(
    discovery: &DaemonDiscovery,
    workspace: &str,
    after: u64,
    emit: &impl Fn(SseFramePayload),
) -> io::Result<()> {
    #[cfg(unix)]
    let socket = tokio::net::UnixStream::connect(&discovery.socket_path).await?;
    #[cfg(windows)]
    let socket =
        tokio::net::windows::named_pipe::ClientOptions::new().open(&discovery.socket_path)?;
    read_events(socket, &discovery.token, workspace, after, emit).await
}

async fn read_events<S: AsyncRead + AsyncWrite + Unpin>(
    socket: S,
    token: &str,
    workspace: &str,
    after: u64,
    emit: &impl Fn(SseFramePayload),
) -> io::Result<()> {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("workspaceId", workspace)
        .append_pair("afterSeq", &after.to_string())
        .finish();
    let request = Request::get(format!("/events/stream?{query}"))
        .header("host", "kipivo.local")
        .header("authorization", format!("Bearer {token}"))
        .header("accept", "text/event-stream")
        .body(Empty::<Bytes>::new())
        .map_err(io::Error::other)?;
    let (mut sender, connection) = http1::handshake(TokioIo::new(socket))
        .await
        .map_err(io::Error::other)?;
    // Keep both futures inside the subscription so cancellation closes idle pipes too.
    let consume = async move {
        let response = tokio::time::timeout(Duration::from_secs(15), sender.send_request(request))
            .await?
            .map_err(io::Error::other)?;
        if response.status() != StatusCode::OK {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut body = response.into_body();
        let mut parser = SseLineParser::new(workspace.to_owned());
        while let Some(frame) = body.frame().await {
            if let Ok(data) = frame.map_err(io::Error::other)?.into_data() {
                parser.feed(&data, emit)?;
            }
        }
        Ok(())
    };
    tokio::pin!(consume);
    tokio::select! {
       result=&mut consume=>result,
       result=connection=>{result.map_err(io::Error::other)?;consume.await}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    #[tokio::test]
    async fn decodes_http_chunks_split_inside_utf8_and_across_idle_reads() {
        let (socket, mut server) = tokio::io::duplex(4096);
        let send = async {
            let mut req = [0; 1024];
            let n = server.read(&mut req).await.unwrap();
            assert!(
                std::str::from_utf8(&req[..n])
                    .unwrap()
                    .contains("workspaceId=test%26id&afterSeq=9")
            );
            server.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n").await.unwrap();
            let data = "event: workspace_event\ndata: {\"name\":\"项目\"}\n\n".as_bytes();
            let split = data.iter().position(|v| *v > 127).unwrap() + 1;
            for part in [&data[..split], &data[split..]] {
                server
                    .write_all(format!("{:x}\r\n", part.len()).as_bytes())
                    .await
                    .unwrap();
                server.write_all(part).await.unwrap();
                server.write_all(b"\r\n").await.unwrap();
                if part.len() == split {
                    tokio::time::sleep(Duration::from_millis(320)).await;
                }
            }
            server.write_all(b"0\r\n\r\n").await.unwrap();
        };
        let frames = Mutex::new(Vec::new());
        let emit = |frame| frames.lock().unwrap().push(frame);
        let (_, result) = tokio::join!(send, read_events(socket, "test", "test&id", 9, &emit));
        result.unwrap();
        let frames = frames.into_inner().unwrap();
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].data_json, "{\"name\":\"项目\"}");
    }
}

#[cfg(test)]
#[tokio::test]
async fn streams_over_local_transport() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[cfg(unix)]
    let (path, accept) = {
        let path = std::env::temp_dir().join(format!("ksse-{}", std::process::id()));
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        let address = path.to_str().unwrap().to_owned();
        (address, async move {
            let (socket, _) = listener.accept().await.unwrap();
            std::fs::remove_file(path).unwrap();
            socket
        })
    };

    #[cfg(windows)]
    let (path, accept) = {
        let path = format!(r"\\.\pipe\kipivo-sse-test-{}", std::process::id());
        let pipe = tokio::net::windows::named_pipe::ServerOptions::new()
            .first_pipe_instance(true)
            .create(&path)
            .unwrap();
        (path, async move {
            pipe.connect().await.unwrap();
            pipe
        })
    };
    let discovery = DaemonDiscovery {
        pid: 0,
        host_id: "test".into(),
        socket_path: path,
        version: "test".into(),
        token: "test".into(),
    };
    let send = async move {
        let mut pipe = accept.await;
        let mut req = [0; 1024];
        assert!(pipe.read(&mut req).await.unwrap() > 0);
        pipe.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\nevent: sync_ready\ndata: {}\n\n").await.unwrap();
        pipe.flush().await.unwrap();
        pipe
    };
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let emit = |frame: SseFramePayload| {
        tx.send(frame).unwrap();
    };
    let run = async {
        let _pipe = send.await;
        assert_eq!(rx.recv().await.unwrap().event_name, "sync_ready");
    };
    tokio::select! {
        result=stream(&discovery,"ws",0,&emit)=>panic!("stream ended early: {result:?}"),
        ()=run=>{},
        ()=tokio::time::sleep(Duration::from_secs(5))=>panic!("local stream timed out")
    };
}
